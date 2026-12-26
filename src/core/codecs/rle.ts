import { appError } from '../model/errors';
import { blank } from '../mask/binary';
import type { SparseMask } from '../model/types';

export type Rle = { size: [number, number]; counts: number[] | string };
export function dimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 134217728
  )
    throw appError('format', 'Неверные или слишком большие размеры изображения.');
}
export function compressCounts(counts: Iterable<number>) {
  let result = '';
  let index = 0,
    older = 0,
    previous = 0;
  const parts: string[] = [];
  for (const count of counts) {
    // COCO использует знаковые группы по 5 бит и разности серий одинакового цвета.
    let value = count - (index > 2 ? older : 0);
    older = previous;
    previous = count;
    index++;
    while (true) {
      const chunk = value & 31;
      value >>= 5;
      const more = value !== (chunk & 16 ? -1 : 0);
      result += String.fromCharCode(48 + chunk + (more ? 32 : 0));
      if (!more) break;
    }
    if (result.length >= 8192) {
      parts.push(result);
      result = '';
    }
  }
  parts.push(result);
  return parts.join('');
}
function* readCounts(text: string) {
  let index = 0,
    older = 0,
    previous = 0,
    pos = 0;
  while (pos < text.length) {
    let value = 0,
      shift = 0,
      chunk: number;
    do {
      chunk = text.charCodeAt(pos++) - 48;
      if (!(chunk >= 0 && chunk <= 63) || shift >= 30)
        throw appError('format', 'Повреждён сжатый RLE.');
      value += (chunk & 31) * 2 ** shift;
      shift += 5;
    } while (chunk & 32);
    if (chunk & 16) value -= 2 ** shift;
    if (index > 2) value += older;
    older = previous;
    previous = value;
    index++;
    yield value;
  }
}
export function expandCounts(text: string) {
  return Array.from(readCounts(text));
}
export function encodeRle(m: SparseMask, width: number, height: number, compressed = true): Rle {
  dimensions(width, height);
  const runs = maskRuns(m, width, height);
  return { size: [height, width], counts: compressed ? compressCounts(runs) : Array.from(runs) };
}
function* maskRuns(m: SparseMask, width: number, height: number) {
  let start = 0,
    filled = false;
  // Столбцы идут слева направо, внутри столбца — сверху вниз.
  for (let x = 0; x < m.width; x++) {
    for (let y = 0; y < m.height; y++) {
      const on = !!m.data[y * m.width + x];
      if (on === filled) continue;
      const pos = (x + m.x) * height + m.y + y;
      yield pos - start;
      start = pos;
      filled = on;
    }
    if (filled && m.height !== height) {
      const end = (x + m.x) * height + m.y + m.height;
      yield end - start;
      start = end;
      filled = false;
    }
  }
  if (filled && m.x + m.width < width) {
    const end = (m.x + m.width) * height;
    yield end - start;
    start = end;
  }
  if (start < width * height) yield width * height - start;
}
export function decodeRle(rle: Rle, reserve?: (width: number, height: number) => void) {
  const [height, width] = rle.size;
  dimensions(width, height);
  const { counts } = rle;
  if (typeof counts !== 'string' && !Array.isArray(counts))
    throw appError('format', 'Не найдены серии RLE.');
  // Второй проход дешевле хранения всех серий для сильно фрагментированной маски.
  const runs = () => (typeof counts === 'string' ? readCounts(counts) : counts);
  let index = 0;
  let left = width,
    top = height,
    right = -1,
    bottom = -1,
    pos = 0;
  for (const count of runs()) {
    if (!Number.isSafeInteger(count) || count < 0 || pos + count > width * height)
      throw appError('format', 'Неверная длина серии RLE.');
    if (index++ % 2 && count) {
      const x = Math.floor(pos / height),
        end = Math.floor((pos + count - 1) / height);
      left = Math.min(left, x);
      right = Math.max(right, end);
      top = Math.min(top, x === end ? pos % height : 0);
      bottom = Math.max(bottom, x === end ? (pos + count - 1) % height : height - 1);
    }
    pos += count;
  }
  if (pos !== width * height) throw appError('format', 'Длина RLE не совпадает с размерами кадра.');
  if (right < left) return blank();
  reserve?.(right - left + 1, bottom - top + 1);
  const mask = blank(left, top, right - left + 1, bottom - top + 1);
  pos = 0;
  index = 0;
  for (const count of runs()) {
    const end = pos + count;
    if (index++ % 2)
      for (let i = pos; i < end; i++)
        mask.data[((i % height) - top) * mask.width + Math.floor(i / height) - left] = 1;
    pos = end;
  }
  return mask;
}
