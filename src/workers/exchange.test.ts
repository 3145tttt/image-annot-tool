import { measureMappedFrames } from '../storage/imageSize';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { annotation, category } from '../core/codecs/common';
import { encodePng } from '../core/codecs/png';
import { maxArchiveBytes, type Options } from '../core/codecs/archive';
import type { Project } from '../core/model/types';
import type { ExchangeJob, ExchangeReply } from './exchange';

const fileName = 'поле/кадр.png';
const project: Project = {
  name: 'Набор',
  mode: 'semantic',
  classTemplate: { classes: [category(5, 'Ядро')] },
  frames: [
    {
      fileName,
      id: fileName,
      width: 4,
      height: 3,
      status: 'done',
      annotations: [
        {
          ...annotation('1', 5, 0),
          mask: { x: 1, y: 0, width: 3, height: 3, data: Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1) },
        },
      ],
    },
  ],
};
const options: Options = { format: 'project', coco: 'auto', compressed: true, holes: 'cancel' };

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('self', {});
  await import('./exchange');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function send(job: ExchangeJob) {
  return new Promise<ExchangeReply>((resolve) => {
    vi.stubGlobal('postMessage', (reply: ExchangeReply, options?: StructuredSerializeOptions) => {
      resolve(structuredClone(reply, options));
    });
    // В Node 22 structuredClone превращает File в Blob без имени. Копируем только модель.
    const data = { ...job };
    if (data.kind === 'export') data.project = structuredClone(data.project);
    self.onmessage!(new MessageEvent('message', { data }));
  });
}

test('Полный ZIP через обработчик возвращает путь, исходные байты, статусы и двоичную маску', async () => {
  const png = encodePng(project.frames[0]!, project.classTemplate.classes, true);
  const files = new Map([[fileName, new File([png], 'кадр.png')]]);
  const zip = await send({ kind: 'export', project, files, options });
  if (zip.kind !== 'zip') throw Error(JSON.stringify(zip));
  const result = await send({
    kind: 'import',
    files: [new File([zip.blob], 'проект.zip')],
  });
  if (result.kind !== 'preview') throw Error(JSON.stringify(result));
  expect(result.incoming.project).toEqual(project);
  expect(result.images.size).toBe(1);
  const image = result.images.get(fileName)!;
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);
});

test('Предупреждение YOLO о дырках предшествует экспорту и исчезает после выбора стратегии', async () => {
  const job = {
    kind: 'export',
    project,
    files: new Map<string, File>(),
    options: { ...options, format: 'yolo' },
  } as const;
  expect(await send(job)).toEqual({ kind: 'holes' });
  expect(await send({ ...job, options: { ...job.options, holes: 'bridge' } })).toMatchObject({
    kind: 'zip',
  });
});

test('После превью измеряются только неизвестные размеры и освобождается bitmap', async () => {
  const close = vi.fn();
  const createBitmap = vi.fn(async () => ({ width: 8, height: 5, close }));
  vi.stubGlobal('createImageBitmap', createBitmap);
  const target = structuredClone(project);
  target.frames.push({
    ...target.frames[0]!,
    id: 'b',
    fileName: 'b.png',
    width: 0,
    height: 0,
    annotations: [],
  });
  const result = await send({
    kind: 'import',
    files: [new File(['0 0 0 1 1 0 1'], 'b.txt')],
  });
  expect(result.kind).toBe('preview');
  expect(createBitmap).not.toHaveBeenCalled();
  const files = new Map([
    [
      'b.png',
      new File([encodePng({ ...target.frames[1]!, width: 8, height: 5 }, [], false)], 'b.png'),
    ],
  ]);
  const measured = await measureMappedFrames(
    target.frames,
    [0, 1],
    files,
    new AbortController().signal,
  );
  expect(measured.map((f) => [f.width, f.height])).toEqual([
    [4, 3],
    [8, 5],
  ]);
  expect(createBitmap).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(target.frames[1]!.width).toBe(0);
});

test('Отсутствующий исходник и повторяющиеся имена дают понятные ошибки', async () => {
  expect(await send({ kind: 'export', project, options, files: new Map() })).toMatchObject({
    kind: 'error',
    message: expect.stringContaining(fileName),
  });
  const file = new File(['0 0 0 0 1 1 1'], 'a.txt');
  expect(await send({ kind: 'import', files: [file, file] })).toMatchObject({
    kind: 'error',
    message: expect.stringMatching(/Повторяется имя файла/),
  });
});

test('Лимит полного архива проверяется до чтения больших изображений', async () => {
  const file = new File([], 'кадр.png');
  Object.defineProperty(file, 'size', { value: maxArchiveBytes + 1 });
  const read = vi.spyOn(file, 'arrayBuffer');
  const reply = await send({
    kind: 'export',
    project,
    options,
    files: new Map([[fileName, file]]),
  });
  expect(reply).toMatchObject({ kind: 'error', message: expect.stringMatching(/2 ГиБ/) });
  expect(read).not.toHaveBeenCalled();
});
test('ZIP читается частями, без полной копии архива', async () => {
  const files = new Map([
    [
      fileName,
      new File([encodePng(project.frames[0]!, project.classTemplate.classes, true)], fileName),
    ],
  ]);
  const zip = await send({ kind: 'export', project, files, options });
  if (zip.kind !== 'zip') throw Error('Нет ZIP');
  const input = new File([zip.blob], 'a.zip');
  const read = vi.spyOn(input, 'arrayBuffer');
  expect(await send({ kind: 'import', files: [input] })).toMatchObject({ kind: 'preview' });
  expect(read).not.toHaveBeenCalled();
});
test('Экспорт запрашивает разметку по кадрам и оставляет буфер истории доступным', async () => {
  const { port1, port2 } = new MessageChannel();
  const original = project.frames[0]!;
  const files = new Map([
    [fileName, new File([encodePng(original, project.classTemplate.classes, true)], fileName)],
  ]);
  const requests: number[] = [];
  port1.onmessage = ({ data }: MessageEvent<number>) => {
    requests.push(data);
    port1.postMessage(original.annotations);
  };
  try {
    const zip = await send({
      kind: 'export',
      project: { ...project, frames: [{ ...original, annotations: [] }] },
      files,
      options,
      port: port2,
    });
    expect(requests).toEqual([0]);
    if (zip.kind !== 'zip') throw Error('Нет ZIP');
    const restored = await send({ kind: 'import', files: [new File([zip.blob], 'a.zip')] });
    if (restored.kind !== 'preview') throw Error('Нет проекта');
    expect(restored.incoming.project).toEqual(project);
    expect(original.annotations[0]?.mask?.data.byteLength).toBe(9);
  } finally {
    port1.close();
    port2.close();
  }
});
test('Лимит ZIP применяется до чтения содержимого', async () => {
  const { readZip } = await import('./readZip');
  const { zipSync } = await import('fflate');
  const input = new File([zipSync({ 'a.txt': new Uint8Array(8) })], 'a.zip');
  await expect(readZip(input, new Map(), 7)).rejects.toThrow(/размер/);
});
test('Полный ZIP с неверными размерами исходника не становится проектом', async () => {
  const png = encodePng({ ...project.frames[0]!, width: 9 }, project.classTemplate.classes, true);
  const files = new Map([[fileName, new File([png], fileName)]]);
  const result = await send({ kind: 'export', project, files, options });
  if (result.kind !== 'zip') throw Error('Нет ZIP');
  expect(await send({ kind: 'import', files: [new File([result.blob], 'a.zip')] })).toMatchObject({
    kind: 'error',
  });
});

test('Оба читателя ZIP отклоняют несовпадение имени в локальном заголовке', async () => {
  const { readZip } = await import('./readZip');
  const { importFiles } = await import('../core/codecs/archive');
  const { zipSync } = await import('fflate');
  const bytes = zipSync({ 'labels/a.txt': new Uint8Array(0) });
  bytes[30] = 120;
  expect(() => importFiles({ 'a.zip': bytes })).toThrow(/Повреждён ZIP/);
  await expect(readZip(new File([bytes], 'a.zip'), new Map())).rejects.toThrow(/Повреждён ZIP/);
});

test('Посторонний повреждённый кадр не блокирует превью маски', async () => {
  const target = structuredClone(project);
  target.frames.push({
    ...target.frames[0]!,
    id: 'b',
    fileName: 'b.png',
    width: 0,
    height: 0,
    annotations: [],
  });
  const result = await send({
    kind: 'import',
    files: [
      new File([encodePng(project.frames[0]!, project.classTemplate.classes, false)], 'кадр.png'),
    ],
  });
  if (result.kind !== 'preview') throw Error(JSON.stringify(result));
  const files = new Map([['b.png', new File(['?'], 'b.png')]]);
  const { suggestMapping } = await import('../core/codecs/mapping');
  const mapping = suggestMapping(result.incoming, target);
  expect(mapping.frames).toEqual([0]);
  await expect(
    measureMappedFrames(target.frames, mapping.frames, files, new AbortController().signal),
  ).resolves.toEqual(target.frames);
});

test('Полный ZIP учитывает остаток после исходника до запроса разметки', async () => {
  const file = new File([], 'кадр.png');
  Object.defineProperty(file, 'size', { value: maxArchiveBytes - 1 });
  const read = vi.spyOn(file, 'slice');
  const reply = await send({
    kind: 'export',
    project,
    options,
    files: new Map([[fileName, file]]),
  });
  expect(reply).toMatchObject({ kind: 'error', message: expect.stringMatching(/разметки/) });
  expect(read).not.toHaveBeenCalled();
});
