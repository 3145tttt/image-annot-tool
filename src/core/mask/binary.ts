import type { Point, SparseMask } from '../model/types';
export type Box = Omit<SparseMask, 'data'>;
export function blank(x = 0, y = 0, width = 0, height = 0): SparseMask {
  return { x, y, width, height, data: new Uint8Array(width * height) };
}
// До экспорта или сохранения неизменённые строки принадлежат исходному снимку.
const edits = new WeakMap<SparseMask, { base: Uint8Array; rows: Map<number, Uint8Array> }>();
export function maskRow(mask: SparseMask, y: number) {
  const change = edits.get(mask);
  const row = change?.rows.get(y);
  if (row) return row;
  return (change?.base ?? mask.data).subarray(y * mask.width, (y + 1) * mask.width);
}
export function hasRowEdits(mask: SparseMask) {
  return edits.has(mask);
}
function interiorStroke(mask: SparseMask, ink: SparseMask, value: number) {
  const previous = edits.get(mask);
  const rows = new Map(previous?.rows);
  let changed = false;
  for (let y = 0; y < ink.height; y++) {
    const index = ink.y - mask.y + y;
    const original = maskRow(mask, index);
    let row = original;
    const paint = maskRow(ink, y);
    for (let x = 0; x < ink.width; x++) {
      const col = ink.x - mask.x + x;
      if (!paint[x] || row[col] === value) continue;
      if (row === original) row = original.slice();
      row[col] = value;
    }
    if (row !== original) {
      rows.set(index, row);
      changed = true;
    }
  }
  if (!changed) return mask;
  const base = previous?.base ?? mask.data;
  const { x, y, width, height } = mask;
  const result: SparseMask = {
    x,
    y,
    width,
    height,
    get data() {
      const data = base.slice();
      for (const [index, row] of rows) data.set(row, index * width);
      Object.defineProperty(this, 'data', {
        value: data,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      edits.delete(this);
      return data;
    },
  };
  edits.set(result, { base, rows });
  return result;
}
export function pixel(m: SparseMask, x: number, y: number) {
  x -= m.x;
  y -= m.y;
  if (x < 0 || y < 0 || x >= m.width || y >= m.height) return 0;
  const change = edits.get(m);
  if (change) return change.rows.get(y)?.[x] ?? change.base[y * m.width + x]!;
  return m.data[y * m.width + x]!;
}
export function bounds(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}
export function crop(m: SparseMask): SparseMask {
  let left = m.width,
    right = -1,
    top = m.height,
    bottom = -1;
  for (let y = 0; y < m.height; y++) {
    const row = m.data.subarray(y * m.width, (y + 1) * m.width);
    const first = row.indexOf(1);
    if (first < 0) continue;
    left = Math.min(left, first);
    right = Math.max(right, row.lastIndexOf(1));
    top = Math.min(y, top);
    bottom = y;
  }
  if (right < 0) return blank();
  if (!left && !top && right === m.width - 1 && bottom === m.height - 1) return m;
  const result = blank(m.x + left, m.y + top, right - left + 1, bottom - top + 1);
  for (let y = top; y <= bottom; y++)
    result.data.set(
      m.data.subarray(y * m.width + left, y * m.width + right + 1),
      (y - top) * result.width,
    );
  return result;
}
// Для истории ищем только изменённый прямоугольник, без временной копии всего объекта.
export function difference(a: SparseMask, b: SparseMask, affected?: Box) {
  if (!a.width) return b;
  if (!b.width) return a;
  const box = affected ?? bounds(a, b);
  let left = box.x + box.width,
    top = box.y + box.height,
    right = -1,
    bottom = -1;
  for (let y = box.y; y < box.y + box.height; y++) {
    const startA = (y - a.y) * a.width,
      startB = (y - b.y) * b.width;
    const sameRow =
      !affected &&
      a.x === b.x &&
      a.width === b.width &&
      startA >= 0 &&
      startB >= 0 &&
      startA < a.data.length &&
      startB < b.data.length;
    let first = box.x,
      last = box.x + box.width - 1;
    if (sameRow) {
      let i = 0,
        j = a.width - 1;
      while (i <= j && a.data[startA + i] === b.data[startB + i]) i++;
      if (i > j) continue;
      while (j > i && a.data[startA + j] === b.data[startB + j]) j--;
      first = a.x + i;
      last = a.x + j;
    } else {
      while (first <= last && pixel(a, first, y) === pixel(b, first, y)) first++;
      if (first > last) continue;
      while (last > first && pixel(a, last, y) === pixel(b, last, y)) last--;
    }
    left = Math.min(left, first);
    right = Math.max(right, last);
    top = Math.min(top, y);
    bottom = y;
  }
  if (right < left) return blank();
  const patch = blank(left, top, right - left + 1, bottom - top + 1);
  let i = 0;
  for (let y = top; y <= bottom; y++)
    for (let x = left; x <= right; x++) patch.data[i++] = pixel(a, x, y) ^ pixel(b, x, y);
  return patch;
}
export function subtractMasks(base: SparseMask, masks: Iterable<SparseMask>) {
  let result = base;
  let trim = false;
  const right = base.x + base.width,
    bottom = base.y + base.height;
  for (const mask of masks) {
    const start = Math.max(base.x, mask.x),
      end = Math.min(right, mask.x + mask.width);
    if (start >= end) continue;
    const stop = Math.min(bottom, mask.y + mask.height);
    for (let y = Math.max(base.y, mask.y); y < stop; y++) {
      let i = (y - base.y) * base.width + start - base.x;
      let j = (y - mask.y) * mask.width + start - mask.x;
      for (let x = start; x < end; x++, i++, j++) {
        if (!mask.data[j] || !result.data[i]) continue;
        // Исходный буфер может использоваться историей и незавершённым сохранением.
        if (result === base) result = { ...base, data: base.data.slice() };
        result.data[i] = 0;
        if (x === base.x || x === right - 1 || y === base.y || y === bottom - 1) trim = true;
      }
    }
  }
  return trim ? crop(result) : result;
}

export function combine(a: SparseMask, b: SparseMask, op: 'union' | 'subtract' | 'xor') {
  if (!b.width) return a;
  // Внутренний штрих не меняет bbox. Для больших правок дешевле один сплошной буфер.
  if (
    op !== 'xor' &&
    a.width * a.height >= 1048576 &&
    b.height < a.height / 2 &&
    b.x > a.x &&
    b.y > a.y &&
    b.x + b.width < a.x + a.width &&
    b.y + b.height < a.y + a.height
  )
    return interiorStroke(a, b, op === 'union' ? 1 : 0);
  if (op === 'subtract') return subtractMasks(a, [b]);
  if (!a.width) return b;
  const { x, y, width, height } = bounds(a, b);
  const sameBounds = x === a.x && y === a.y && width === a.width && height === a.height;
  let out = sameBounds ? a : blank(x, y, width, height);
  if (!sameBounds)
    for (let row = 0; row < a.height; row++)
      out.data.set(
        a.data.subarray(row * a.width, (row + 1) * a.width),
        (row + a.y - y) * width + a.x - x,
      );
  for (let row = Math.max(y, b.y); row < Math.min(y + height, b.y + b.height); row++) {
    for (let col = Math.max(x, b.x); col < Math.min(x + width, b.x + b.width); col++) {
      if (!b.data[(row - b.y) * b.width + col - b.x]) continue;
      const i = (row - y) * width + col - x;
      if (op === 'union' && out.data[i]) continue;
      if (out === a) out = { ...a, data: a.data.slice() };
      out.data[i] = op === 'xor' ? 1 - out.data[i]! : 1;
    }
  }
  // Внутренний штрих не может удалить крайние пиксели обрезанной маски.
  if (
    op === 'union' ||
    (sameBounds &&
      b.x > a.x &&
      b.y > a.y &&
      b.x + b.width < a.x + a.width &&
      b.y + b.height < a.y + a.height)
  )
    return out;
  return crop(out);
}
export function unionMasks(masks: SparseMask[]) {
  let box: Box | undefined;
  for (const mask of masks) if (mask.width) box = box ? bounds(box, mask) : mask;
  if (!box) return blank();
  const out = blank(box.x, box.y, box.width, box.height);
  for (const mask of masks) addMask(out, mask);
  return out;
}
export function addMask(out: SparseMask, mask: SparseMask) {
  for (let y = 0; y < mask.height; y++) {
    const offset = (mask.y + y - out.y) * out.width + mask.x - out.x;
    for (let x = 0; x < mask.width; x++)
      if (mask.data[y * mask.width + x]) out.data[offset + x] = 1;
  }
}
export type Shape = 'circle' | 'square';
export function stamp(size: number, shape: Shape) {
  const rows: { offset: number; start: number; end: number }[] = [];
  const half = Math.floor(size / 2);
  for (let i = 0; i < size; i++) {
    const radius =
      shape === 'circle' ? Math.sqrt((size / 2) ** 2 - (i + 0.5 - size / 2) ** 2) : size / 2;
    const start = Math.ceil(size / 2 - radius - 0.5);
    rows.push({ offset: i - half, start: start - half, end: size - start - half });
  }
  return rows;
}
export function line(a: Point, b: Point, visit: (x: number, y: number) => void) {
  let x = Math.floor(a.x),
    y = Math.floor(a.y);
  const endX = Math.floor(b.x),
    endY = Math.floor(b.y);
  const dx = Math.abs(endX - x),
    dy = -Math.abs(endY - y),
    sx = x < endX ? 1 : -1,
    sy = y < endY ? 1 : -1;
  let error = dx + dy;
  while (true) {
    visit(x, y);
    if (x === endX && y === endY) break;
    const twice = 2 * error;
    if (twice >= dy) {
      error += dy;
      x += sx;
    }
    if (twice <= dx) {
      error += dx;
      y += sy;
    }
  }
}
export function stroke(points: Point[], size: number, shape: Shape, width: number, height: number) {
  let left = width,
    top = height,
    right = 0,
    bottom = 0;
  const half = Math.floor(size / 2);
  for (const p of points) {
    const x = Math.floor(p.x) - half,
      y = Math.floor(p.y) - half;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + size);
    bottom = Math.max(bottom, y + size);
  }
  left = Math.max(0, left);
  top = Math.max(0, top);
  right = Math.min(width, right);
  bottom = Math.min(height, bottom);
  if (left >= right || top >= bottom) return blank();
  const m = blank(left, top, right - left, bottom - top),
    rows = stamp(size, shape);
  function paint(x: number, y: number) {
    for (const row of rows) {
      const j = y + row.offset;
      if (j < top || j >= bottom) continue;
      const first = Math.max(left, x + row.start),
        last = Math.min(right, x + row.end);
      const base = (j - top) * m.width - left;
      if (first < last) m.data.fill(1, base + first, base + last);
    }
  }
  points.forEach((point, i) => line(points[i - 1] ?? point, point, paint));
  return crop(m);
}
// Внешний фон не является дыркой, даже если его площадь меньше порога.
export function clean(m: SparseMask, limit: number, holes: boolean) {
  const out = { ...m, data: m.data.slice() },
    target = holes ? 0 : 1;
  const { data, width } = out;
  let queue = new Uint32Array(Math.min(data.length, 4096));
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== target) continue;
    let head = 0,
      tail = 1,
      count = 1,
      border = false;
    queue[0] = i;
    data[i] = 2;
    function add(j: number) {
      if (data[j] === target) {
        data[j] = 2;
        if (tail === queue.length) {
          // Большую компоненту уже не меняем, поэтому можно забыть обработанные пиксели.
          if (count > limit && head >= tail / 2) {
            queue.copyWithin(0, head, tail);
            tail -= head;
            head = 0;
          } else {
            const larger = new Uint32Array(Math.min(data.length, tail * 2));
            larger.set(queue);
            queue = larger;
          }
        }
        queue[tail++] = j;
        count++;
      }
    }
    while (head < tail) {
      const j = queue[head++]!,
        x = j % width;
      if (!x || x === width - 1 || j < width || j >= data.length - width) border = true;
      if (x) add(j - 1);
      if (x < width - 1) add(j + 1);
      add(j - width);
      add(j + width);
    }
    if (count <= limit && (!holes || !border))
      for (let k = 0; k < count; k++) data[queue[k]!] = 1 - target;
  }
  for (let i = 0; i < data.length; i++) if (data[i] === 2) data[i] = target;
  return crop(out);
}
