import { strFromU8 } from 'fflate';
import { appError } from '../model/errors';
export const maxAnnotationBytes = 512 * 1024 * 1024;
export const maxArchiveBytes = 2 ** 31;

export function safe(path: string) {
  if (
    !path ||
    path.startsWith('/') ||
    /^[a-z]:/i.test(path) ||
    path.includes('\\') ||
    path.split('/').some((s) => s === '..' || s === '__proto__' || s === 'constructor') ||
    path.includes('\0')
  )
    throw appError('format', 'Недопустимый путь в архиве.');
  return path;
}

// Один разбор заголовков для буфера и File. Читатель возвращает только запрошенный диапазон.
export function* zipDirectory(fileSize: number, limit = maxArchiveBytes) {
  const invalid = appError('format', 'Повреждён ZIP или неподдерживаемый каталог архива.');
  function* read(offset: number, length: number): Generator<[number, number], DataView, DataView> {
    if (offset < 0 || offset + length > fileSize) throw invalid;
    return yield [offset, length];
  }
  const length = Math.min(65557, fileSize);
  const tail = yield* read(fileSize - length, length);
  let end = length - 22;
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + tail.getUint16(end + 20, true) !== length)
  )
    end--;
  if (end < 0) throw invalid;
  let count = tail.getUint16(end + 10, true);
  let start = tail.getUint32(end + 16, true);
  let size = tail.getUint32(end + 12, true);
  if (end >= 20 && tail.getUint32(end - 20, true) === 0x07064b50) {
    const header = yield* read(Number(tail.getBigUint64(end - 12, true)), 56);
    if (header.getUint32(0, true) !== 0x06064b50) throw invalid;
    count = Number(header.getBigUint64(32, true));
    size = Number(header.getBigUint64(40, true));
    start = Number(header.getBigUint64(48, true));
  }
  if (count > 50000 || size > 32 * 1024 * 1024)
    throw appError('format', 'Слишком большой каталог ZIP.');
  const directory = yield* read(start, size);
  const entries = [];
  const seen = new Set<string>();
  let total = 0,
    pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > size) throw invalid;
    if (directory.getUint32(pos, true) !== 0x02014b50 || directory.getUint16(pos + 8, true) & 1)
      throw invalid;
    const method = directory.getUint16(pos + 10, true);
    const checksum = directory.getUint32(pos + 16, true);
    const packed = directory.getUint32(pos + 20, true);
    const raw = directory.getUint32(pos + 24, true);
    const namesize = directory.getUint16(pos + 28, true);
    const offset = directory.getUint32(pos + 42, true);
    if (pos + 46 + namesize > size) throw invalid;
    const name = safe(
      strFromU8(new Uint8Array(directory.buffer, directory.byteOffset + pos + 46, namesize)),
    );
    if (seen.has(name)) throw appError('format', 'Повторяется путь в архиве.');
    seen.add(name);
    if ((method !== 0 && method !== 8) || (!method && packed !== raw) || offset + packed > start)
      throw invalid;
    total += raw;
    if (total > limit) throw appError('format', 'Распакованный архив превышает допустимый размер.');
    pos +=
      46 + namesize + directory.getUint16(pos + 30, true) + directory.getUint16(pos + 32, true);
    if (pos > size) throw invalid;
    entries.push({ name, packed, raw, offset, checksum, method });
  }
  const root = entries[0]?.name.split('/')[0] + '/';
  const prefix = seen.has('project.json')
    ? ''
    : seen.has(root + 'project.json') && entries.every((entry) => entry.name.startsWith(root))
      ? root
      : undefined;
  let retained = 0;
  const files = [];
  let previousEnd = 0;
  for (const entry of entries.sort((a, b) => a.offset - b.offset)) {
    const { offset, packed, raw, checksum, method, name } = entry;
    if (offset < previousEnd) throw invalid;
    const local = yield* read(offset, 30);
    if (local.getUint32(0, true) !== 0x04034b50 || local.getUint16(8, true) !== method)
      throw invalid;
    const localName = yield* read(offset + 30, local.getUint16(26, true));
    if (
      strFromU8(new Uint8Array(localName.buffer, localName.byteOffset, localName.byteLength)) !==
      name
    )
      throw invalid;
    const first = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    previousEnd = first + packed;
    if (previousEnd > start) throw invalid;
    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
    const image = prefix !== undefined && name.startsWith(prefix + 'images/');
    if (!image && (retained += raw) > maxAnnotationBytes)
      throw appError('format', 'Файлы разметки в архиве превышают 512 МиБ.');

    files.push({
      name,
      method,
      raw,
      checksum,
      first,
      end: previousEnd,
      imagePath: image ? name.slice((prefix?.length ?? 0) + 7) : undefined,
    });
  }
  return files;
}
