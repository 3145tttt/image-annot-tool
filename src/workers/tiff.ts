import type { Page } from 'utif2';
import { appError } from '../core/model/errors';
import { dimensions } from '../core/codecs/rle';

const invalid = () => appError('image', 'Страница TIFF повреждена или формат не поддерживается.');
async function read(file: File, start: number, size: number) {
  if (start < 0 || start + size > file.size) throw invalid();
  return new DataView(await file.slice(start, start + size).arrayBuffer());
}
// Для списка кадров достаточно каталогов IFD, без чтения полос изображения.
export async function tiffPages(file: File, index?: number, directory?: number) {
  const header = await read(file, 0, 8);
  const little = header.getUint16(0) === 0x4949;
  if ((!little && header.getUint16(0) !== 0x4d4d) || header.getUint16(2, little) !== 42)
    throw invalid();
  const pages = [];
  const seen = new Set<number>();
  const directories: number[] = [];
  let offset = directory ?? header.getUint32(4, little),
    budget = 32 * 1024 * 1024;
  while (offset) {
    if (seen.has(offset) || seen.size >= 50000) throw invalid();
    seen.add(offset);
    directories.push(offset);
    const count = (await read(file, offset, 2)).getUint16(0, little);
    budget -= count * 12 + 6;
    if (budget < 0) throw invalid();
    const entries = await read(file, offset + 2, count * 12 + 4);
    const page: Partial<Page> = {};
    for (let i = 0; i < count; i++) {
      const at = i * 12;
      const tag = entries.getUint16(at, little);
      if (
        tag !== 256 &&
        tag !== 257 &&
        ((directory === undefined && index !== pages.length) ||
          ![
            258, 259, 262, 266, 273, 277, 278, 279, 284, 317, 320, 322, 323, 324, 325, 338, 339,
            347, 530,
          ].includes(tag))
      )
        continue;
      const type = entries.getUint16(at + 2, little),
        n = entries.getUint32(at + 4, little);
      const step = type === 3 ? 2 : type === 4 ? 4 : type === 1 || type === 7 ? 1 : 0;
      if (!step || !n || n > 1048576 || (budget -= step * n) < 0 || page[`t${tag}`])
        throw invalid();
      const external = n * step > 4;
      const data = external
        ? await read(file, entries.getUint32(at + 8, little), step * n)
        : entries;
      const values = [];
      for (let k = 0; k < n; k++) {
        const pos = (external ? 0 : at + 8) + k * step;
        values.push(
          step === 4
            ? data.getUint32(pos, little)
            : step === 2
              ? data.getUint16(pos, little)
              : data.getUint8(pos),
        );
      }
      page[`t${tag}`] = values;
    }
    const width = page.t256?.[0] ?? 0,
      height = page.t257?.[0] ?? 0;
    dimensions(width, height);
    if (directory !== undefined || index === pages.length)
      return { pages, page, little, directories };
    pages.push({ width, height });
    offset = entries.getUint32(count * 12, little);
  }
  if (!pages.length || index !== undefined) throw invalid();
  return { pages, page: undefined, little, directories };
}

export async function readPage(file: File, index: number, directory?: number) {
  const { page, little } = await tiffPages(file, index, directory);
  if (!page) throw invalid();
  const tiled = !!page.t322;
  const offsets = tiled ? page.t324 : page.t273;
  const sizes = tiled ? page.t325 : page.t279;
  if (!offsets || !sizes || offsets.length !== sizes.length) throw invalid();
  if (tiled) dimensions(page.t322![0]!, page.t323?.[0] ?? 0);
  let length = 2;
  for (const [i, size] of sizes.entries()) {
    if (offsets[i]! + size > file.size) throw invalid();
    length += size;
    if (!size || length > 768 * 1024 * 1024) throw invalid();
  }
  const buffer = new Uint8Array(length);
  buffer.fill(little ? 73 : 77, 0, 2);
  let dest = 2;
  for (let i = 0; i < offsets.length; i++) {
    const start = offsets[i]!;
    offsets[i] = dest;
    const size = sizes[i]!;
    if (start + size > file.size) throw invalid();
    for (let n = 0; n < size; n += 4194304) {
      const chunk = await read(file, start + n, Math.min(4194304, size - n));
      buffer.set(new Uint8Array(chunk.buffer), dest);
      dest += chunk.byteLength;
    }
  }
  return { buffer: buffer.buffer, page: page as Page };
}
