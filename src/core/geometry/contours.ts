import { appError } from '../model/errors';
import type { Annotation, Point, Polygon, SparseMask } from '../model/types';
import { blank, crop, pixel } from '../mask/binary';

export function inside(ring: Point[], p: Point) {
  let hit = false,
    prev = ring.at(-1)!;
  for (const next of ring) {
    if (
      prev.y > p.y !== next.y > p.y &&
      p.x < prev.x + ((p.y - prev.y) * (next.x - prev.x)) / (next.y - prev.y)
    )
      hit = !hit;
    prev = next;
  }
  return hit;
}
export function contains(item: Annotation, p: Point) {
  if (item.mask) return !!pixel(item.mask, Math.floor(p.x), Math.floor(p.y));
  return item.polygons!.some(
    (poly) => inside(poly.outer, p) && !poly.holes.some((h) => inside(h, p)),
  );
}
export function polygonBounds(polygons: Polygon[]) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const poly of polygons)
    for (const p of poly.outer) {
      left = Math.min(left, Math.floor(p.x));
      top = Math.min(top, Math.floor(p.y));
      right = Math.max(right, Math.ceil(p.x));
      bottom = Math.max(bottom, Math.ceil(p.y));
    }
  if (right <= left || bottom <= top) return;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
export function raster(polygons: Polygon[], target?: SparseMask) {
  const box = target ?? polygonBounds(polygons);
  if (!box) return blank();
  const { x: left, y: top, width, height } = box;
  const right = left + width,
    bottom = top + height;
  const mask = target ?? blank(left, top, width, height);
  // Проверяем центр пикселя, горизонтальные рёбра не добавляют пересечений.
  for (const poly of polygons) {
    type Edge = { a: Point; b: Point; end: number };
    const starts = new Map<number, Edge[]>();
    let first = bottom,
      last = top;
    for (const ring of [poly.outer, ...poly.holes]) {
      let a = ring.at(-1)!;
      for (const b of ring) {
        const begin = Math.max(top, Math.ceil(Math.min(a.y, b.y) - 0.5));
        const end = Math.min(bottom, Math.ceil(Math.max(a.y, b.y) - 0.5));
        if (begin < end) {
          const edges = starts.get(begin) ?? [];
          edges.push({ a, b, end });
          starts.set(begin, edges);
          first = Math.min(first, begin);
          last = Math.max(last, end);
        }
        a = b;
      }
    }
    const active = new Set<Edge>();
    for (let row = first; row < last; row++) {
      const y = row + 0.5;
      for (const edge of starts.get(row) ?? []) active.add(edge);
      const cuts: number[] = [];
      for (const edge of active) {
        if (edge.end <= row) {
          active.delete(edge);
          continue;
        }
        const { a, b } = edge;
        cuts.push(Math.ceil(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y) - 0.5));
      }
      cuts.sort((a, b) => a - b);
      const base = (Math.floor(y) - top) * mask.width - left;
      for (let i = 1; i < cuts.length; i += 2) {
        const start = Math.max(left, cuts[i - 1]!);
        const end = Math.min(right, cuts[i]!);
        if (start < end) mask.data.fill(1, base + start, base + end);
      }
    }
  }
  return target ?? crop(mask);
}
export function asMask(item: Annotation) {
  return item.mask ?? raster(item.polygons!);
}
export function distance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
  );
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
export function area(ring: Point[]) {
  let sum = 0,
    a = ring.at(-1)!;
  for (const b of ring) {
    sum += a.x * b.y - b.x * a.y;
    a = b;
  }
  return sum / 2;
}
export function simplify(ring: Point[], epsilon: number, work = { remaining: 20000000 }) {
  if (!epsilon || ring.length <= 3) return ring;
  const points = [...ring, ring[0]!],
    keep = new Set([0]),
    stack: [number, number][] = [[0, ring.length]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    if ((work.remaining -= last - first) < 0) return ring;
    let max = epsilon,
      index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = distance(points[i]!, points[first]!, points[last]!);
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (index >= 0) {
      keep.add(index);
      stack.push([first, index], [index, last]);
    }
  }
  const result = ring.filter((_, i) => keep.has(i));
  return result.length >= 3 && area(result) * area(ring) > 0 && !crossesItself(result, work, true)
    ? result
    : ring;
}
export function vector(mask: SparseMask, epsilon = 0) {
  const { width, data } = mask;
  const polygons: Polygon[] = [],
    holes: Point[][] = [];
  // Ориентированные рёбра обходятся по часовой стрелке вокруг заполненных пикселей.

  const stride = width + 1;
  // Четыре направления на узел, два узла на байт.
  const edges = new Uint8Array(Math.ceil((stride * (mask.height + 1)) / 2));
  let edgeCount = 0;
  function directions(key: number) {
    return (edges[key >> 1]! >> ((key & 1) * 4)) & 15;
  }
  function add(key: number, dir: number) {
    if (++edgeCount > 4000000)
      throw appError('geometry', 'Слишком много граничных пикселей. Очистите маску от шума.');
    edges[key >> 1]! |= 1 << (dir + 4 * (key & 1));
  }
  // Полные и пустые участки строки пропускаем целиком.
  for (let y = 0; y < mask.height; y++) {
    const offset = y * width;
    const row = data.subarray(offset, offset + width);
    const above = y ? data.subarray(offset - width, offset) : undefined;
    const below =
      y + 1 < mask.height ? data.subarray(offset + width, offset + 2 * width) : undefined;
    for (let start = row.indexOf(1); start >= 0;) {
      const zero = row.indexOf(0, start);
      const end = zero < 0 ? width : zero,
        base = y * stride;
      add(base + start + stride, 3);
      add(base + end, 1);
      for (let x = start; x < end;) {
        if (above?.[x]) {
          const next = above.indexOf(0, x);
          if (next < 0) break;
          x = next;
        } else {
          add(base + x, 0);
          x++;
        }
      }
      for (let x = start; x < end;) {
        if (below?.[x]) {
          const next = below.indexOf(0, x);
          if (next < 0) break;
          x = next;
        } else {
          add(base + x + 1 + stride, 2);
          x++;
        }
      }
      start = end === width ? -1 : row.indexOf(1, end);
    }
  }
  const steps = [1, stride, -1, -stride];
  for (let start = 0; start < stride * (mask.height + 1); start++)
    while (directions(start)) {
      let key = start,
        dir = Math.log2(directions(key) & -directions(key));
      const ring: Point[] = [];
      do {
        edges[key >> 1]! ^= 1 << (dir + 4 * (key & 1));
        key += steps[dir]!;
        const choices = directions(key);
        const next =
          key === start ? -1 : [(dir + 1) % 4, dir, (dir + 3) % 4].find((d) => choices & (1 << d))!;
        if (next !== dir)
          ring.push({ x: mask.x + (key % stride), y: mask.y + Math.floor(key / stride) });
        dir = next;
      } while (key !== start);
      if (area(ring) > 0) polygons.push({ outer: ring, holes: [] });
      else holes.push(ring);
    }
  if (!holes.length && !epsilon) return polygons;
  const areas = new Map(polygons.map((poly) => [poly, area(poly.outer)]));
  polygons.sort((a, b) => areas.get(a)! - areas.get(b)!);
  let remaining = 20000000;
  for (const hole of holes) {
    const owner = polygons.find((poly) => {
      if ((remaining -= poly.outer.length) < 0)
        throw appError('geometry', 'Слишком много вложенных контуров.');
      return inside(poly.outer, hole[0]!);
    });
    if (!owner) throw appError('geometry', 'Не удалось определить внешний контур отверстия.');
    owner.holes.push(hole);
  }
  if (epsilon > 0) {
    const work = { remaining };
    const candidate: Polygon[] = [];
    for (const poly of polygons) {
      const outer = simplify(poly.outer, epsilon, work);
      const simplified = poly.holes.map((h) => simplify(h, epsilon, work));
      if (work.remaining >= 0 && validHoles(outer, simplified, undefined, work)) {
        candidate.push({ outer, holes: simplified });
      } else return polygons;
    }
    if (!preservesNesting(polygons, candidate, work)) return polygons;
    // Упрощение не должно соединять острова или разрывать перемычки.
    const restored = vector(raster(candidate));
    if (
      restored.length === polygons.length &&
      restored.every((p, i) => p.holes.length === polygons[i]!.holes.length)
    )
      return candidate;
  }
  return polygons;
}

// Растр не показывает касания между центрами пикселей. Проверяем также вложенность островов.
function preservesNesting(original: Polygon[], candidate: Polygon[], work: { remaining: number }) {
  for (const [i, part] of candidate.entries()) {
    for (let j = 0; j < candidate.length; j++) {
      if (i === j) continue;
      const other = candidate[j]!;
      const before = original[j]!;
      const boundaries = [other.outer, ...other.holes];
      const previous = [before.outer, ...before.holes];
      for (const [k, ring] of boundaries.entries()) {
        if ((work.remaining -= part.outer.length * ring.length + previous[k]!.length) < 0)
          return false;
        if (intersects(part.outer, ring)) return false;
        if (inside(ring, part.outer[0]!) !== inside(previous[k]!, original[i]!.outer[0]!))
          return false;
      }
    }
  }
  return true;
}

function side(a: Point, b: Point, p: Point) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

// Касания в вершинах возможны после векторизации бинарной маски.
export function crossesItself(ring: Point[], work = { remaining: 20000000 }, simplifying = false) {
  const edges = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return { a, b, left: Math.min(a.x, b.x), right: Math.max(a.x, b.x) };
  });
  edges.sort((a, b) => a.left - b.left);
  let checks = 0;
  for (const [i, { a, b, right }] of edges.entries()) {
    for (let j = i + 1; j < edges.length; j++) {
      const other = edges[j]!;
      if (other.left > right) break;
      if (++checks > 10000000 || --work.remaining < 0) {
        if (simplifying) return true;
        throw appError('geometry', 'Слишком сложный контур. Упростите геометрию.');
      }
      const { a: c, b: d } = other;
      if (
        simplifying &&
        b !== c &&
        d !== a &&
        Math.max(a.y, b.y) >= Math.min(c.y, d.y) &&
        Math.max(c.y, d.y) >= Math.min(a.y, b.y) &&
        side(a, b, c) * side(a, b, d) <= 0 &&
        side(c, d, a) * side(c, d, b) <= 0
      )
        return true;
      if (side(a, b, c) === 0 && side(a, b, d) === 0) {
        const axis = a.x === b.x ? 'y' : 'x';
        if (
          Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis])) >
          Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]))
        )
          return true;
      }
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}
export function intersects(first: Point[], second: Point[]) {
  let a = first.at(-1)!;
  for (const b of first) {
    let c = second.at(-1)!;
    for (const d of second) {
      if (
        Math.max(a.x, b.x) >= Math.min(c.x, d.x) &&
        Math.max(c.x, d.x) >= Math.min(a.x, b.x) &&
        Math.max(a.y, b.y) >= Math.min(c.y, d.y) &&
        Math.max(c.y, d.y) >= Math.min(a.y, b.y) &&
        side(a, b, c) * side(a, b, d) <= 0 &&
        side(c, d, a) * side(c, d, b) <= 0
      )
        return true;
      c = d;
    }
    a = b;
  }
  return false;
}

export function validHoles(
  outer: Point[],
  holes: Point[][],
  changed?: number,
  work = { remaining: 20000000 },
) {
  for (const [i, hole] of holes.entries()) {
    if (changed === undefined || changed === -1 || changed === i) {
      if ((work.remaining -= outer.length * hole.length) < 0) return false;
      if (!inside(outer, hole[0]!) || intersects(outer, hole)) return false;
    }
    if (changed === -1) continue;
    if (changed !== undefined && changed !== i) continue;
    const end = changed === undefined ? i : holes.length;
    for (let j = 0; j < end; j++) {
      if (j === i) continue;
      const other = holes[j]!;
      if ((work.remaining -= other.length * hole.length) < 0) return false;
      if (inside(hole, other[0]!) || inside(other, hole[0]!) || intersects(hole, other))
        return false;
    }
  }
  return true;
}
