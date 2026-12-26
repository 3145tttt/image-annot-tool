import { appError, isAppError } from '../core/model/errors';
import { floodFill, labels, restoreRegion, type Region } from '../core/segmentation/regions';
import type { SegmentationPrompt } from '../core/segmentation/types';
import type { Box } from '../core/mask/binary';

type Mat = { data: Uint8Array; delete(): void };
type OpenCV = {
  Mat: new () => Mat;
  Rect: new (x: number, y: number, width: number, height: number) => { delete?(): void };
  Size: new (width: number, height: number) => { delete?(): void };
  CV_8UC4: number;
  CV_8UC1: number;
  COLOR_RGBA2RGB: number;
  GC_INIT_WITH_MASK: number;
  MORPH_ELLIPSE: number;
  MORPH_OPEN: number;
  MORPH_CLOSE: number;
  matFromArray(rows: number, cols: number, type: number, data: Uint8Array): Mat;

  cvtColor(src: Mat, dst: Mat, code: number): void;
  grabCut(
    src: Mat,
    mask: Mat,
    rect: object,
    bg: Mat,
    fg: Mat,
    iterations: number,
    mode: number,
  ): void;
  getStructuringElement(shape: number, size: object): Mat;
  morphologyEx(src: Mat, dst: Mat, op: number, kernel: Mat): void;
};
type Grab = {
  kind: 'grab';
  region: Region;
  box: Box;
  rgba: Uint8Array;
  marks: Extract<SegmentationPrompt, { kind: 'scribbles' }> | undefined;
  radius: number;
  refine: boolean;
};
export type Work =
  | Grab
  | {
      kind: 'flood';
      width: number;
      height: number;
      rgba: Uint8Array;
      seed: Extract<SegmentationPrompt, { kind: 'seed' }>;
    };
let cv: OpenCV;
let previous: Uint8Array | undefined;

async function initialize() {
  postMessage({ ratio: 0.6, status: 'Подготовка модуля WASM…' });
  const runtime = (
    self as typeof self & { cv?: OpenCV & { then?: (ready: (module: OpenCV) => void) => void } }
  ).cv;
  if (!runtime) throw appError('segmentation', 'Не найдена библиотека OpenCV.js.');
  // Старые сборки возвращают объект с then, который разрешается сам в себя.
  if (runtime.then)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(appError('segmentation', 'Истекло время запуска OpenCV.')),
        60000,
      );
      runtime.then!((module) => {
        clearTimeout(timer);
        cv = module;
        resolve();
      });
    });
  else cv = runtime;
  if (typeof cv.grabCut !== 'function')
    throw appError('segmentation', 'В локальной сборке OpenCV нет функции grabCut.');
}
function segment(job: Grab) {
  const { region, box, marks, rgba, radius } = job;
  const { rows, cols } = region;
  if (rgba.length !== rows * cols * 4)
    throw appError('segmentation', 'Размер области GrabCut не совпадает с данными изображения.');
  const initial = labels(region, box, marks, job.refine ? previous : undefined);
  const resources: { delete?(): void }[] = [];
  function keep<T extends { delete?(): void }>(value: T) {
    resources.push(value);
    return value;
  }
  try {
    const scaled = keep(cv.matFromArray(rows, cols, cv.CV_8UC4, rgba));
    const rgb = keep(new cv.Mat());
    cv.cvtColor(scaled, rgb, cv.COLOR_RGBA2RGB);
    const mask = keep(cv.matFromArray(rows, cols, cv.CV_8UC1, initial));
    const fg = keep(new cv.Mat()),
      bg = keep(new cv.Mat()),
      rect = keep(new cv.Rect(0, 0, cols, rows));
    postMessage({ ratio: 0.35, status: 'Отделение объекта от фона…' });
    cv.grabCut(rgb, mask, rect, bg, fg, 3, cv.GC_INIT_WITH_MASK);
    postMessage({ ratio: 0.85, status: 'Восстановление исходного разрешения…' });
    if (radius) {
      const binary = mask.data;
      for (let i = 0; i < initial.length; i++) binary[i] = binary[i]! & 1;
      const size = keep(new cv.Size(radius * 2 + 1, radius * 2 + 1));
      const kernel = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, size));
      cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, kernel);
      cv.morphologyEx(mask, mask, cv.MORPH_OPEN, kernel);
    }
    const pixels = mask.data;
    for (let i = 0; i < initial.length; i++) if (initial[i]! < 2) pixels[i] = initial[i]!;
    previous = pixels.slice();
    return restoreRegion(region, pixels);
  } finally {
    for (const value of resources.reverse()) value.delete?.();
  }
}
self.onmessage = async ({ data }: MessageEvent<Work | { kind: 'init'; grab: boolean }>) => {
  try {
    if (data.kind === 'init') {
      if (data.grab) await initialize();
      postMessage({ ready: true });
      return;
    }
    const mask =
      data.kind === 'grab'
        ? segment(data)
        : floodFill(data.rgba, data.width, data.height, data.seed);
    postMessage({ mask }, { transfer: [mask.data.buffer] });
  } catch (error) {
    postMessage({
      error: isAppError(error)
        ? error.message
        : 'Не удалось выполнить сегментацию. Проверьте выделение и штрихи.',
    });
  }
};
