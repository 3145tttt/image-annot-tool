import { appError } from '../core/model/errors';
import entry from './segmentation.ts?worker&url';
import type { Work } from './segmentation';
import type { ImageTileSource, InteractiveSegmentationProvider } from '../core/segmentation/types';
import { grabRegion } from '../core/segmentation/regions';
import type { SparseMask } from '../core/model/types';

type Reply =
  { ratio: number; status: string } | { ready: true } | { error: string } | { mask: SparseMask };
function provider(grab: boolean, direct = false): InteractiveSegmentationProvider {
  let worker: Worker | undefined, image: ImageTileSource | undefined;
  let ready = false;
  let cancel: ((error: Error) => void) | undefined;
  let progress: ((ratio: number, status: string) => void) | undefined;
  function send(job?: Work) {
    return new Promise<SparseMask | undefined>((resolve, reject) => {
      if (!worker || cancel) {
        reject(appError('segmentation', 'Обработчик ещё не готов.'));
        return;
      }
      const active = worker;
      function clear() {
        active.onmessage = null;
        active.onerror = null;
        active.onmessageerror = null;
        cancel = undefined;
      }
      cancel = (error) => {
        clear();
        reject(error);
      };
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ('ratio' in data) {
          progress?.(data.ratio, data.status);
          return;
        }
        clear();
        if ('error' in data) reject(appError('segmentation', data.error));
        else resolve('mask' in data ? data.mask : undefined);
      };
      worker.onerror = worker.onmessageerror = () => {
        clear();
        active.terminate();
        worker = undefined;
        ready = false;
        reject(appError('segmentation', 'Ошибка запуска обработчика сегментации.'));
      };
      try {
        if (job) worker.postMessage(job, [job.rgba.buffer]);
        else {
          const base = new URL(import.meta.env.BASE_URL, document.baseURI);
          worker.postMessage({
            entry: new URL(entry, document.baseURI).href,
            opencv: grab ? new URL('opencv.js', base).href : null,
          });
        }
      } catch {
        clear();
        reject(appError('segmentation', 'Не удалось передать данные обработчику сегментации.'));
      }
    });
  }
  return {
    id: grab ? 'grabcut' : 'flood-fill',
    name: grab ? 'GrabCut' : 'Волшебная палочка',
    supportedPrompts: grab ? ['box', 'scribbles'] : ['seed'],
    isReady: () => ready,
    async init(onProgress) {
      progress = onProgress;
      if (ready) return;
      if (direct) {
        ready = true;
        return;
      }
      const base = new URL(import.meta.env.BASE_URL, document.baseURI);
      worker = new Worker(new URL('segmentation-worker.js', base));
      try {
        await send();
        ready = true;
        progress?.(1, 'Готово');
      } catch (error) {
        worker?.terminate();
        worker = undefined;
        throw error;
      }
    },
    async setImage(source) {
      image = source;
    },
    async predict(prompts, options) {
      if (!image || !ready) throw appError('segmentation', 'Сначала откройте изображение.');
      const { width, height } = image;
      const seed = prompts.find((p) => p.kind === 'seed');
      const boxPrompt = prompts.find((p) => p.kind === 'box');
      let job: Work;
      if (!grab && seed) {
        if (image.flood) return image.flood(seed);
        job = {
          kind: 'flood',
          width,
          height,
          seed,
          rgba: await image.readRgba(0, 0, width, height),
        };
      } else if (grab && boxPrompt) {
        const [x, y, w, h] = boxPrompt.bbox;
        const box = { x, y, width: w, height: h },
          region = grabRegion(box, width, height);
        const { roi } = region;
        const rgba = await image.readRgba(
          roi.x,
          roi.y,
          roi.width,
          roi.height,
          region.cols,
          region.rows,
        );
        job = {
          kind: 'grab',
          region,
          box,
          rgba,
          marks: prompts.find((p) => p.kind === 'scribbles'),
          radius: Number(options?.radius ?? 0),
          refine: options?.refine === true,
        };
      } else throw appError('segmentation', 'Не указан прямоугольник или точка.');
      const mask = await send(job);
      if (!mask) throw appError('segmentation', 'Не получена маска.');
      return mask;
    },
    async dispose() {
      worker?.terminate();
      worker = undefined;
      image = undefined;
      ready = false;
      cancel?.(appError('segmentation', 'Операция отменена.'));
      cancel = undefined;
      progress = undefined;
    },
  };
}
export const FloodFillProvider = (direct = false) => provider(false, direct);
export const OpenCvGrabCutProvider = () => provider(true);
export const providers = { W: FloodFillProvider, G: OpenCvGrabCutProvider };
