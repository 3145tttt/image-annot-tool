import { appError } from '../model/errors';
import { crc } from './crc';
import { encode, hasPngSignature } from 'fast-png';
import { unzlibSync, strFromU8 } from 'fflate';
import type { Frame, AnnotationClass, SparseMask } from '../model/types';
import { blank } from '../mask/binary';
import { asMask } from '../geometry/contours';
import { annotation, category } from './common';
import { dimensions } from './rle';

function join(parts: Uint8Array[]) {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
export function encodePng(frame: Frame, classes: AnnotationClass[], rgb: boolean) {
  const { width, height } = frame;
  dimensions(width, height);
  const colors = new Map<number, number>();
  const used = new Set<number>([0]);
  for (const c of classes) {
    const value = rgb ? parseInt(c.color.slice(1), 16) : c.id;
    if (used.has(value))
      throw appError('format', 'Для RGB назначьте классам уникальные цвета, кроме чёрного фона.');
    if (!rgb && value > 65535) throw appError('format', 'PNG поддерживает ID классов до 65535.');
    used.add(value);
    colors.set(c.id, value);
  }
  const depth = !rgb && classes.some((c) => c.id > 255) ? 16 : 8;
  const channels = rgb ? 3 : 1;
  const pixels =
    depth === 16 ? new Uint16Array(width * height) : new Uint8Array(width * height * channels);
  for (const item of frame.annotations.slice().sort((a, b) => a.zOrder - b.zOrder)) {
    const value = colors.get(item.classId);
    if (!value) throw appError('format', 'Объект относится к неизвестному классу.');
    const m = asMask(item);
    for (let y = 0; y < m.height; y++) {
      let pos = ((m.y + y) * width + m.x) * channels;
      for (let x = 0; x < m.width; x++, pos += channels) {
        if (!m.data[y * m.width + x]) continue;
        if (rgb) {
          pixels[pos] = value >> 16;
          pixels[pos + 1] = (value >> 8) & 255;
          pixels[pos + 2] = value & 255;
        } else pixels[pos] = value;
      }
    }
  }
  const encoded = encode({ width, height, depth, channels, data: pixels });
  if (!(encoded.buffer instanceof ArrayBuffer)) return encoded.slice();
  return new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c,
    da = Math.abs(p - a),
    db = Math.abs(p - b),
    dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

export function decodePng(
  bytes: Uint8Array,
  fileName: string,
  classes: AnnotationClass[],
  reserve?: (width: number, height: number) => void,
) {
  if (!hasPngSignature(bytes)) throw appError('format', 'Неверная сигнатура PNG.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  let transparency: Uint8Array | undefined;
  let palette: Uint8Array | undefined;
  let width = 0,
    height = 0,
    depth = 0,
    type = 0,
    ended = false;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = view.getUint32(pos),
      end = pos + 8 + length;
    if (end + 4 > bytes.length || view.getUint32(end) !== crc(bytes.subarray(pos + 4, end)))
      throw appError('format', 'Повреждён блок PNG.');
    const name = strFromU8(bytes.subarray(pos + 4, pos + 8));
    const data = bytes.subarray(pos + 8, end);
    if (name === 'IHDR') {
      if (pos !== 8 || length !== 13) throw appError('format', 'Повреждён заголовок PNG.');
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      depth = data[8]!;
      type = data[9]!;
      if (
        data[12] ||
        data[10] ||
        data[11] ||
        ![0, 2, 3, 4, 6].includes(type) ||
        !(
          (type === 0 && [1, 2, 4, 8, 16].includes(depth)) ||
          (type === 3 && [1, 2, 4, 8].includes(depth)) ||
          depth === 8
        )
      )
        throw appError(
          'format',
          'Нужна маска PNG без чересстрочной развёртки, ID до 16 бит или RGB 8 бит.',
        );
    } else if (name === 'IDAT') parts.push(data);
    else if (name === 'tRNS') transparency = data;
    else if (name === 'PLTE') palette = data;
    else if (name === 'IEND') {
      ended = true;
      break;
    }
    pos = end + 4;
  }
  dimensions(width, height);
  if (!ended || !parts.length) throw appError('format', 'Неполный PNG.');
  const channels = type === 6 ? 4 : type === 2 ? 3 : type === 4 ? 2 : 1;
  const stride = Math.ceil((channels * depth) / 8),
    row = 1 + Math.ceil((width * channels * depth) / 8);
  // fast-png не ограничивает размер распаковки IDAT. Оставляем один байт для выявления переполнения.
  const data = unzlibSync(join(parts), { out: new Uint8Array(row * height + 1) });
  if (data.length !== row * height) throw appError('format', 'Неверная длина данных PNG.');
  // Фильтры PNG восстанавливаются по байтам до разбора каналов.
  for (let y = 0; y < height; y++) {
    const filter = data[y * row]!;
    if (filter > 4) throw appError('format', 'Неизвестный фильтр PNG.');
    if (!filter) continue;
    for (let x = 1; x < row; x++) {
      const i = y * row + x,
        a = x > stride ? data[i - stride]! : 0,
        b = y ? data[i - row]! : 0,
        c = y && x > stride ? data[i - row - stride]! : 0;
      const diff =
        filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c);
      data[i] = data[i]! + diff;
    }
  }
  const rgb = type === 2 || type === 6 || type === 3;
  const transparent =
    transparency && (type === 0 || type === 2)
      ? new DataView(transparency.buffer, transparency.byteOffset, transparency.byteLength)
      : undefined;
  if (transparent && transparent.byteLength !== channels * 2)
    throw appError('format', 'Неверная прозрачность PNG.');
  function sample(x: number, y: number) {
    const start = y * row + 1;
    const i = start + x * stride;
    const value =
      depth < 8
        ? (data[start + Math.floor((x * depth) / 8)]! >> (8 - depth - ((x * depth) % 8))) &
          ((1 << depth) - 1)
        : data[i]!;
    if (type === 3) {
      if (transparency?.[value] === 0) return 0;
      if (!palette || value * 3 + 2 >= palette.length)
        throw appError('format', 'Повреждена палитра PNG.');
      return palette[value * 3]! * 65536 + palette[value * 3 + 1]! * 256 + palette[value * 3 + 2]!;
    }
    if ((type === 6 || type === 4) && !data[i + stride - 1]) return 0;
    if (transparent) {
      if (
        type === 0 &&
        transparent.getUint16(0) === (depth === 16 ? value * 256 + data[i + 1]! : value)
      )
        return 0;
      if (
        type === 2 &&
        transparent.getUint16(0) === value &&
        transparent.getUint16(2) === data[i + 1] &&
        transparent.getUint16(4) === data[i + 2]
      )
        return 0;
    }
    if (rgb) return value * 65536 + data[i + 1]! * 256 + data[i + 2]!;
    return depth === 16 ? value * 256 + data[i + 1]! : value;
  }
  const boxes = new Map<number, { left: number; top: number; right: number; bottom: number }>();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = sample(x, y);
      if (!value) continue;
      const box = boxes.get(value);
      if (box) {
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.bottom = y;
      } else boxes.set(value, { left: x, top: y, right: x, bottom: y });
      if (boxes.size > 65535)
        throw appError(
          'format',
          'Слишком много цветов. Проверьте, что загружена маска, а не фотография.',
        );
    }
  const frame: Frame = {
    fileName,
    id: fileName,
    width,
    height,
    status: boxes.size ? 'inProgress' : 'unannotated',
    annotations: [],
  };
  const additions: AnnotationClass[] = [];
  const masks = new Map<number, SparseMask>();
  let next = 1,
    total = 0;
  const ids = new Set(classes.map((c) => c.id));
  const lookup = new Map(classes.map((c) => [rgb ? parseInt(c.color.slice(1), 16) : c.id, c]));
  if (rgb && lookup.size !== classes.length)
    throw appError('format', 'Цвета классов в палитре должны быть уникальными.');
  for (const [value, b] of boxes) {
    let label = lookup.get(value);
    if (!label) {
      while (ids.has(next)) next++;
      const color = '#' + value.toString(16).padStart(6, '0');
      label = category(rgb ? next : value, rgb ? 'Цвет ' + color : 'Класс ' + value);
      if (rgb) label.color = color as AnnotationClass['color'];
      additions.push(label);
      ids.add(label.id);
    }
    const w = b.right - b.left + 1,
      h = b.bottom - b.top + 1;
    total += w * h;
    if (total > 536870912) throw appError('format', 'Слишком много областей для одной маски PNG.');
    reserve?.(w, h);
    const mask = blank(b.left, b.top, w, h);
    masks.set(value, mask);
    frame.annotations.push({
      ...annotation(String(label.id), label.id, frame.annotations.length),
      mask,
    });
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const m = masks.get(sample(x, y));
      if (m) m.data[(y - m.y) * m.width + x - m.x] = 1;
    }
  for (const label of additions) classes.push(label);
  return { frame, rgb };
}
