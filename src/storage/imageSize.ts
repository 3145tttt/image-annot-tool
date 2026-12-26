import type { Frame } from '../core/model/types';
import { dimensions } from '../core/codecs/rle';
import { appError } from '../core/model/errors';

export async function inspectImage(file: File) {
  const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const v = new DataView(bytes.buffer);
  function checked(width: number, height: number) {
    dimensions(width, height);
    return { width, height };
  }
  const invalid = appError('image', 'Не удалось проверить формат изображения: ' + file.name);
  if (bytes.length < 4) throw invalid;
  const magic = v.getUint32(0);
  if (magic === 0x89504e47) return checked(v.getUint32(16), v.getUint32(20));
  if (v.getUint16(0) === 0x424d) {
    if (v.getUint32(14, true) === 12) return checked(v.getUint16(18, true), v.getUint16(20, true));
    return checked(v.getInt32(18, true), Math.abs(v.getInt32(22, true)));
  }
  if (magic === 0x52494646 && v.getUint32(8) === 0x57454250) {
    const codec = v.getUint32(12);
    if (codec === 0x56503858)
      return checked(1 + (v.getUint32(23, true) >>> 8), 1 + (v.getUint32(26, true) >>> 8));
    if (codec === 0x5650384c) {
      const bits = v.getUint32(21, true);
      return checked(1 + (bits & 16383), 1 + ((bits >>> 14) & 16383));
    }
    if (codec === 0x56503820)
      return checked(v.getUint16(26, true) & 16383, v.getUint16(28, true) & 16383);
  }
  if (v.getUint16(0) === 0xffd8) {
    let pos = 2;
    for (let i = 0; i < 4096 && pos < file.size; i++) {
      const block =
        pos + 10 <= bytes.length
          ? new DataView(bytes.buffer, pos)
          : new DataView(await file.slice(pos, pos + 10).arrayBuffer());
      if (block.getUint8(0) !== 255) break;
      const marker = block.getUint8(1);
      if (marker === 255) {
        pos++;
        continue;
      }
      if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker))
        return checked(block.getUint16(7), block.getUint16(5));
      if (marker === 218 || marker === 217) break;
      pos += 2 + block.getUint16(2);
    }
    throw appError('image', 'Не удалось прочитать размеры JPEG.');
  }
  throw invalid;
}

export async function verifySize(file: File, width: number, height: number) {
  const size = await inspectImage(file);
  if (size.width === width && size.height === height) return;
  // EXIF может менять ориентацию при декодировании.
  if (size.width === height && size.height === width) {
    const bitmap = await createImageBitmap(file);
    try {
      if (bitmap.width === width && bitmap.height === height) return;
    } finally {
      bitmap.close();
    }
  }
  throw appError('image', 'Изменились размеры кадра: ' + file.name);
}

export async function measureMappedFrames(
  frames: Frame[],
  indexes: number[],
  files: Map<string, File>,
  signal: AbortSignal,
) {
  const measured = frames.slice();
  for (const index of indexes) {
    signal.throwIfAborted();
    const frame = measured[index];
    if (!frame || frame.width) continue;
    const file = files.get(frame.fileName);
    if (!file) throw appError('format', 'Нет изображения ' + frame.fileName);
    await inspectImage(file);
    signal.throwIfAborted();
    const bitmap = await createImageBitmap(file);
    try {
      signal.throwIfAborted();
      dimensions(bitmap.width, bitmap.height);
      measured[index] = { ...frame, width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  }
  return measured;
}
