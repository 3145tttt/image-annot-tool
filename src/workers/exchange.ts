import { tiffPages } from './tiff';
import { inspectImage, verifySize } from '../storage/imageSize';
import { readZip } from './readZip';
import { importEntries } from '../core/codecs/archive';
import { appError, isAppError } from '../core/model/errors';
import {
  archiveEntries,
  encodeFrames,
  zipEntries,
  importFiles,
  maxArchiveBytes,
  maxAnnotationBytes,
  type Files,
  type Imported,
  type Options,
} from '../core/codecs/archive';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { dimensions } from '../core/codecs/rle';
import type { Project } from '../core/model/types';

export type ExchangeJob =
  | {
      kind: 'export';
      port?: MessagePort;
      project: Project;
      files: Map<string, File>;
      options: Options;
    }
  | { kind: 'import'; files: File[] };
export type ExchangeReply =
  | { kind: 'error'; message: string }
  | { kind: 'holes' }
  | { kind: 'zip'; blob: Blob }
  | { kind: 'preview'; incoming: Imported; images: Map<string, File> };

async function measure(project: Project, files: Map<string, File>) {
  for (const frame of project.frames) {
    if (frame.width && frame.height) continue;
    const file = files.get(frame.fileName);
    if (!file) throw appError('format', 'Нет изображения ' + frame.fileName);
    await inspectImage(file);
    const bitmap = await createImageBitmap(file);
    try {
      dimensions(bitmap.width, bitmap.height);
      frame.width = bitmap.width;
      frame.height = bitmap.height;
    } finally {
      bitmap.close();
    }
  }
}
async function entriesFor(
  project: Project,
  options: Options,
  port?: MessagePort,
  limit = maxAnnotationBytes,
) {
  if (!port) return archiveEntries(project, options, limit);
  try {
    const steps = encodeFrames(project, options, limit);
    let step = steps.next();
    while (!step.done) {
      const index = step.value;
      const annotations = await new Promise<Project['frames'][number]['annotations']>(
        (resolve, reject) => {
          port.onmessage = (event) => resolve(event.data);
          port.onmessageerror = () => reject(appError('format', 'Не удалось передать кадр.'));
          port.postMessage(index);
        },
      );
      step = steps.next(annotations);
    }
    return step.value;
  } finally {
    port.close();
  }
}
async function run(job: ExchangeJob) {
  const bytes: Files = Object.create(null);
  if (job.kind === 'export') {
    const { project, files, options } = job;
    await measure(project, files);
    if (options.format === 'project') {
      const names = new Set(project.frames.map((frame) => frame.fileName));
      let total = 0;
      for (const name of names) {
        const file = files.get(name);
        if (!file) throw appError('format', 'Нет изображения ' + name);
        total += file.size;
        if (total > maxArchiveBytes)
          throw appError('format', 'Размер исходных изображений превышает 2 ГиБ.');
      }
      const entries = await entriesFor(
        project,
        options,
        job.port,
        Math.min(maxAnnotationBytes, maxArchiveBytes - total),
      );
      if (names.size + Object.keys(entries).length > 50000)
        throw appError('format', 'Слишком много файлов в архиве.');
      let annotationBytes = 0;
      for (const entry of Object.values(entries)) annotationBytes += entry.length;
      if (annotationBytes > maxAnnotationBytes)
        throw appError('format', 'Файлы разметки в архиве превышают 512 МиБ.');
      total += annotationBytes;
      if (total > maxArchiveBytes)
        throw appError('format', 'Размер данных до сжатия превышает 2 ГиБ.');
      const parts: Blob[] = [];
      const zip = new Zip((error, chunk) => {
        if (error) throw error;
        parts.push(new Blob([chunk.slice()]));
      });
      try {
        for (const [name, data] of Object.entries(entries)) {
          const entry = new ZipDeflate(name, { level: 4 });
          zip.add(entry);
          entry.push(data, true);
        }
        // Исходники читаем порциями. Повторно сжимать JPEG и PNG дорого.
        const block = 4 * 1024 * 1024;
        for (const name of names) {
          const file = files.get(name)!;
          const entry = new ZipPassThrough('images/' + name);
          zip.add(entry);
          for (let offset = 0; offset < file.size; offset += block) {
            entry.push(
              new Uint8Array(await file.slice(offset, offset + block).arrayBuffer()),
              offset + block >= file.size,
            );
          }
          if (!file.size) throw appError('format', 'Пустой исходник ' + name);
        }
        zip.end();
        const blob = new Blob(parts, { type: 'application/zip' });
        if (blob.size > maxArchiveBytes) throw appError('format', 'Размер архива превышает 2 ГиБ.');
        postMessage({ kind: 'zip', blob });
      } finally {
        zip.terminate();
      }
      return;
    }
    let output;
    try {
      output = zipEntries(await entriesFor(project, options, job.port));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'holes') {
        postMessage({ kind: 'holes' });
        return;
      }
      throw error;
    }
    postMessage({ kind: 'zip', blob: new Blob([output], { type: 'application/zip' }) });
    return;
  }
  let total = 0;
  const zip = job.files.find((file) => file.name.toLowerCase().endsWith('.zip'));
  if (zip && (job.files.length !== 1 || zip.size > maxArchiveBytes))
    throw appError('format', 'Выберите один архив до 2 ГиБ.');
  if (!zip)
    for (const file of job.files) {
      total += file.size;
      if (total > maxArchiveBytes) throw appError('format', 'Размер файлов превышает 2 ГиБ.');
      const name = (file.webkitRelativePath || '').replace(/^[^/]+\//, '') || file.name;
      if (bytes[name])
        throw appError('format', 'Повторяется имя файла: ' + name + '. Выберите ZIP с подпапками.');
      bytes[name] = new Uint8Array(await file.arrayBuffer());
    }
  const images = new Map<string, File>();
  const incoming = zip
    ? importEntries(await readZip(zip, images), new Set(images.keys()))
    : importFiles(bytes);
  const used = new Set(incoming.project.frames.map((frame) => frame.fileName));
  for (const name of images.keys()) if (!used.has(name)) images.delete(name);
  for (const [name, data] of Object.entries(incoming.images)) {
    images.set(
      name,
      new File(
        [data.buffer instanceof ArrayBuffer ? (data as Uint8Array<ArrayBuffer>) : data.slice()],
        name.split('/').at(-1)!,
        {
          lastModified: job.files[0]!.lastModified,
        },
      ),
    );
  }
  if (incoming.format === 'project') {
    const stacks = new Map<string, { width: number; height: number }[]>();
    for (const frame of incoming.project.frames) {
      const file = images.get(frame.fileName);
      if (!file) throw appError('format', 'Нет изображения ' + frame.fileName);
      if (frame.pageIndex === undefined) await verifySize(file, frame.width, frame.height);
      else {
        let pages = stacks.get(frame.fileName);
        if (!pages) {
          pages = (await tiffPages(file)).pages;
          stacks.set(frame.fileName, pages);
        }
        const page = pages[frame.pageIndex];
        if (
          !Number.isSafeInteger(frame.pageIndex) ||
          page?.width !== frame.width ||
          page.height !== frame.height
        )
          throw appError('format', 'Неверная страница TIFF: ' + frame.fileName);
      }
    }
  }
  incoming.images = {};
  const transfer = new Set<ArrayBuffer>();
  for (const frame of incoming.project.frames)
    for (const item of frame.annotations) {
      if (item.mask?.data.buffer instanceof ArrayBuffer) transfer.add(item.mask.data.buffer);
    }
  postMessage({ kind: 'preview', incoming, images }, { transfer: [...transfer] });
}
self.onmessage = ({ data }: MessageEvent<ExchangeJob>) => {
  run(data).catch((error) =>
    postMessage({
      kind: 'error',
      message: isAppError(error)
        ? error.message
        : 'Ошибка чтения или записи. Проверьте формат, целостность файлов и размеры изображений.',
    }),
  );
};
