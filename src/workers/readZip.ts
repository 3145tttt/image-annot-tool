import { Inflate } from 'fflate';
import type { Files } from '../core/codecs/archive';
import { zipDirectory, maxArchiveBytes } from '../core/codecs/zip';
import { crc } from '../core/codecs/crc';
import { appError } from '../core/model/errors';

// Размеры берём из центрального каталога. У потоковых ZIP их нет в локальном заголовке.
export async function readZip(file: File, images: Map<string, File>, limit = maxArchiveBytes) {
  const invalid = appError('format', 'Повреждён ZIP или неподдерживаемый каталог архива.');
  async function read(offset: number, length: number) {
    if (offset < 0 || offset + length > file.size) throw invalid;
    return new DataView(await file.slice(offset, offset + length).arrayBuffer());
  }
  const directory = zipDirectory(file.size, limit);
  let step = directory.next();
  while (!step.done) step = directory.next(await read(...step.value));
  const files: Files = Object.create(null);
  for (const { name, method, raw, checksum, first, end, imagePath } of step.value) {
    const image = imagePath !== undefined;
    const output = image ? undefined : new Uint8Array(raw);
    const parts: Blob[] = [];
    let actual = 0;
    let written = 0;
    function append(data: Uint8Array) {
      if (written + data.length > raw) throw invalid;
      actual = crc(data, actual);
      if (output) output.set(data, written);
      else if (method) parts.push(new Blob([data.slice()]));
      written += data.length;
    }
    const decoder = method === 8 ? new Inflate(append) : undefined;
    const block = decoder ? 16384 : 1024 * 1024;
    for (let at = first; at < end; at += block) {
      const chunk = new Uint8Array((await read(at, Math.min(block, end - at))).buffer);
      if (decoder) decoder.push(chunk, at + block >= end);
      else append(chunk);
    }
    if (written !== raw || actual !== checksum)
      throw appError('format', 'Повреждена запись ZIP: ' + name);
    if (output) files[name] = output;
    else if (raw) {
      const path = imagePath!;
      images.set(
        path,
        new File(method ? parts : [file.slice(first, end)], path.split('/').at(-1)!, {
          lastModified: file.lastModified,
        }),
      );
    }
  }
  return files;
}
