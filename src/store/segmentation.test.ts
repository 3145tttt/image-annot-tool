import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { category } from '../core/codecs/common';
import { pixel } from '../core/mask/binary';
import type { Project } from '../core/model/types';
import type { Work } from '../workers/segmentation';

const baseURI = 'https://example.test/annotator/';
const source = {
  width: 100,
  height: 80,
  readRgba: vi.fn(
    async (_x: number, _y: number, width: number, height: number) =>
      new Uint8Array(width * height * 4),
  ),
};
const mask = { x: 30, y: 20, width: 2, height: 1, data: Uint8Array.of(1, 1) };
const worker = {
  onerror: null as (() => void) | null,
  onmessage: null as ((event: MessageEvent) => void) | null,
  postMessage: vi.fn<(job: Work | { opencv: string | null }, transfer?: Transferable[]) => void>(),
  terminate: vi.fn(),
};
let segmentation: typeof import('./segmentation');
let session: typeof import('./session');
let editor: typeof import('./editor');
let disconnect: (() => void) | undefined;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv('BASE_URL', './');
  vi.stubGlobal('document', Object.assign(new EventTarget(), { baseURI }));
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('Worker', function () {
    return worker;
  });
  session = await import('./session');
  editor = await import('./editor');
  segmentation = await import('./segmentation');
  const project: Project = {
    name: 'Тест',
    mode: 'instance',
    classTemplate: { classes: [category(1, 'Клетка')] },
    frames: ['a', 'b'].map((id) => ({
      id,
      fileName: id + '.png',
      width: 100,
      height: 80,
      status: 'unannotated',
      annotations: [],
    })),
  };
  session.useSession.setState({
    project,
    source: { name: project.name, files: new Map(), demo: true },
  });
});
afterEach(() => {
  disconnect?.();
  disconnect = undefined;
  segmentation.releaseGrab();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function start(tool: 'W' | 'G') {
  editor.choose(tool);
  disconnect = segmentation.connect(tool, source);
  expect(worker.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      opencv: tool === 'G' ? baseURI + 'opencv.js' : null,
    }),
  );
  worker.onmessage!(new MessageEvent('message', { data: { ready: true } }));
  await vi.waitFor(() => expect(segmentation.useSegmentation.getState().ready).toBe(true));
}

test('Палочка передаёт точку в исходных координатах, игнорирует повторный клик и допускает отмену', async () => {
  await start('W');
  segmentation.useSegmentation.setState({ tolerance: 5, contiguous: false });
  const pending = segmentation.predict({ x: 30.9, y: 20.1 });
  await segmentation.predict({ x: 65, y: 41 });
  expect(source.readRgba).toHaveBeenCalledExactlyOnceWith(0, 0, 100, 80);
  const [job, buffers] = worker.postMessage.mock.lastCall!;
  expect(job).toMatchObject({
    kind: 'flood',
    seed: { x: 30, y: 20, tolerance: 5, contiguous: false },
  });
  if (!('rgba' in job)) throw Error('Нет пикселей');
  expect(buffers?.[0]).toBe(job.rgba.buffer);
  worker.onmessage!(new MessageEvent('message', { data: { mask } }));
  await pending;
  expect(session.useSession.getState().project?.frames[0]?.annotations[0]?.mask).toEqual(mask);
  session.undo();
  expect(session.useSession.getState().project?.frames[0]?.annotations).toEqual([]);
});

test('Запоздавший ответ палочки после смены кадра не изменяет разметку', async () => {
  await start('W');
  const pending = segmentation.predict({ x: 30, y: 20 });
  await Promise.resolve();
  session.useSession.setState({ index: 1 });
  worker.onmessage!(new MessageEvent('message', { data: { mask } }));
  await pending;
  expect(session.useSession.getState().project?.frames.map((frame) => frame.annotations)).toEqual([
    [],
    [],
  ]);
  expect(segmentation.useSegmentation.getState().busy).toBe(false);
});

test('GrabCut читает только ROI, разделяет штрихи и создаёт объект после подтверждения', async () => {
  await start('G');
  segmentation.rectangle({ x: 39.7, y: 29.2 }, { x: 20.3, y: 10.1 });
  editor.useEditor.setState({ size: 1 });
  segmentation.mark(
    [
      { x: 30, y: 20 },
      { x: 31, y: 20 },
    ],
    100,
    80,
  );
  segmentation.useSegmentation.setState({ mode: 'bg' });
  segmentation.mark([{ x: 30, y: 20 }], 100, 80);
  const { fg, bg, stale } = segmentation.useSegmentation.getState();
  expect(stale).toBe(true);
  expect(pixel(fg, 30, 20)).toBe(0);
  expect(pixel(fg, 31, 20)).toBe(1);
  expect(pixel(bg, 30, 20)).toBe(1);
  const pending = segmentation.predict();
  await Promise.resolve();
  expect(source.readRgba).toHaveBeenCalledExactlyOnceWith(12, 2, 36, 36, 36, 36);
  expect(worker.postMessage.mock.lastCall![0]).toMatchObject({
    kind: 'grab',
    box: { x: 20, y: 10, width: 20, height: 20 },
    marks: { fgMask: fg, bgMask: bg },
    refine: false,
  });
  worker.onmessage!(new MessageEvent('message', { data: { mask } }));
  await pending;
  expect(session.useSession.getState().project?.frames[0]?.annotations).toHaveLength(0);
  expect(segmentation.useSegmentation.getState()).toMatchObject({ stale: false, result: mask });
  segmentation.applyGrab(true);
  expect(editor.useEditor.getState().tool).toBe('V');
  expect(session.useSession.getState().project?.frames[0]?.annotations[0]?.polygons).toHaveLength(
    1,
  );
  disconnect!();
  disconnect = undefined;
  expect(worker.terminate).not.toHaveBeenCalled();
  segmentation.releaseGrab();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

test('Отмена во время обработки завершает Worker и сбрасывает состояние', async () => {
  await start('W');
  const pending = segmentation.predict({ x: 1, y: 2 });
  await Promise.resolve();
  disconnect!();
  disconnect = undefined;
  await pending;
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(segmentation.useSegmentation.getState()).toMatchObject({
    ready: false,
    busy: false,
    result: null,
    status: '',
  });
  expect(session.useSession.getState().project?.frames[0]?.annotations).toEqual([]);
});
test('Палочка с каналом изображения не запускает второй Worker', async () => {
  editor.choose('W');
  disconnect = segmentation.connect('W', { ...source, flood: async () => mask });
  await vi.waitFor(() => expect(segmentation.useSegmentation.getState().ready).toBe(true), {
    timeout: 200,
  });
  expect(worker.postMessage).not.toHaveBeenCalled();
});

test('Смена выделения отменяет ответ палочки', async () => {
  await start('W');
  const pending = segmentation.predict({ x: 1, y: 1 });
  editor.select('другой');
  await Promise.resolve();
  worker.onmessage!(new MessageEvent('message', { data: { mask } }));
  await pending;
  expect(session.useSession.getState().project!.frames[0]!.annotations).toHaveLength(0);
});
test('Отказ в записи сохраняет GrabCut', () => {
  editor.choose('G');
  segmentation.useSegmentation.setState({ result: { ...mask, x: 101 } });
  segmentation.applyGrab(false);
  expect(editor.useEditor.getState().tool).toBe('G');
});
test('Авария обработчика сбрасывает готовность', async () => {
  await start('W');
  const pending = segmentation.predict({ x: 1, y: 1 });
  await Promise.resolve();
  worker.onerror!();
  await pending;
  expect(segmentation.useSegmentation.getState().ready).toBe(false);
});
