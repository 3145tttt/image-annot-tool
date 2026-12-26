import { inspectImage } from '../storage/imageSize';
import { readPage, tiffPages } from './tiff';
import { appError, isAppError } from '../core/model/errors';
import { floodFill } from '../core/segmentation/regions';
import type { SegmentationPrompt } from '../core/segmentation/types';
import { dimensions } from '../core/codecs/rle';
import * as UTIF from 'utif2';
import { intensityTable, limits, type Stretch } from '../core/model/stretch';

let displayed: Uint8ClampedArray | undefined;
export type Request =
  | {
      kind: 'tile';
      port: MessagePort;
      x: number;
      y: number;
      width: number;
      height: number;
      cols?: number;
      rows?: number;
    }
  | { kind: 'flood'; port: MessagePort; seed: Extract<SegmentationPrompt, { kind: 'seed' }> }
  | { kind: 'pages'; file: File; withOffsets?: boolean }
  | { kind: 'open'; file: File; directory?: number; page: number | undefined }
  | { kind: 'render'; stretch: Stretch; gamma: number };
export type Reply =
  | { kind: 'pages'; directories?: number[]; pages: { width: number; height: number }[] }
  | { kind: 'image'; bitmap: ImageBitmap; depth: number }
  | { kind: 'error'; message: string };

let sampleDepth = 8;
let samples: Uint16Array | undefined;
let bounds: ReturnType<typeof limits>;
let original: Uint8ClampedArray<ArrayBuffer> | undefined;
let width = 0,
  height = 0,
  channels = 1,
  inverted = false;

async function decodePage(file: File, index: number, directory?: number) {
  const { page, buffer } = await readPage(file, index, directory);
  const pages = [page];
  if (!page || page.t284?.[0] === 2)
    throw appError('image', 'Страница TIFF отсутствует или каналы записаны раздельно.');
  dimensions(page.t256?.[0] ?? 0, page.t257?.[0] ?? 0);
  const depth = page.t258?.[0] ?? 1;
  const samplesPerPixel = page.t277?.[0] ?? 1;
  if (
    ![1, 2, 4, 8, 16, 32].includes(depth) ||
    !Number.isInteger(samplesPerPixel) ||
    samplesPerPixel < 1 ||
    samplesPerPixel > 4
  )
    throw appError('image', 'Неподдерживаемая глубина или число каналов TIFF.');
  if (
    depth === 32 &&
    (samplesPerPixel !== 1 ||
      ![0, 1].includes(page.t262?.[0] ?? 1) ||
      ![1, 2, 3].includes(page.t339?.[0] ?? 1) ||
      (page.t317?.[0] ?? 1) !== 1)
  )
    throw appError('image', 'Для TIFF 32 бит требуется один серый канал без предиктора.');
  UTIF.decodeImage(buffer, page, pages);
  width = page.width;
  height = page.height;
  if (!page.data || !width || !height) throw appError('image', 'Не удалось прочитать данные TIFF.');

  sampleDepth = depth;
  if (depth === 32) {
    const data = new DataView(page.data.buffer, page.data.byteOffset, page.data.byteLength);
    const little = new Uint8Array(buffer)[0] === 73;
    const format = page.t339?.[0] ?? 1;
    const read =
      format === 3
        ? data.getFloat32.bind(data)
        : format === 2
          ? data.getInt32.bind(data)
          : data.getUint32.bind(data);
    let min = Infinity,
      max = -Infinity;
    for (let i = 0; i < width * height; i++) {
      const value = read(i * 4, little);
      if (!Number.isFinite(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    if (!Number.isFinite(min)) throw appError('image', 'TIFF не содержит конечных значений.');
    // Шкала окна едина для 16 и 32 бит. Файл сохраняется в исходной точности.
    samples = new Uint16Array(width * height);
    for (let i = 0; i < samples.length; i++) {
      const value = read(i * 4, little);
      if (Number.isFinite(value) && max > min)
        samples[i] = Math.round(((value - min) / (max - min)) * 65535);
    }
    inverted = page.t262?.[0] === 0;
    channels = 1;
    bounds = limits(samples, channels);
  } else if (depth === 16) {
    channels = page.t277?.[0] ?? 1;
    inverted = page.t262?.[0] === 0;
    if (
      channels < 1 ||
      channels > 4 ||
      ![0, 1, 2].includes(page.t262?.[0] ?? 1) ||
      (page.t339?.[0] ?? 1) !== 1 ||
      page.data.byteLength < width * height * channels * 2
    )
      throw appError('image', 'Ожидается 16-битный TIFF без знака, серый или RGB.');
    // utif2 приводит 16-битные отсчёты к little-endian при декодировании.
    samples = new Uint16Array(page.data.buffer, page.data.byteOffset, width * height * channels);
    bounds = limits(samples, channels);
  } else original = new Uint8ClampedArray(UTIF.toRGBA8(page).buffer as ArrayBuffer);
}

function pixels(stretch: Stretch, gamma: number) {
  if (!samples && original && gamma === 1) return original;
  const result = new Uint8ClampedArray(width * height * 4);
  if (samples) {
    const [low, high] =
      stretch.mode === 'manual'
        ? [stretch.level - stretch.window / 2, stretch.level + stretch.window / 2]
        : bounds[stretch.mode];
    const table = intensityTable(low!, high!, gamma);
    for (let i = 0, j = 0; i < result.length; i += 4, j += channels) {
      const red = table[samples[j]!]!;
      result[i] = inverted ? 255 - red : red;
      result[i + 1] = channels < 3 ? result[i]! : table[samples[j + 1]!]!;
      result[i + 2] = channels < 3 ? result[i]! : table[samples[j + 2]!]!;
      result[i + 3] = channels % 2 === 0 ? samples[j + channels - 1]! / 257 : 255;
    }
  } else if (original) {
    const table = intensityTable(0, 255, gamma);
    for (let i = 0; i < result.length; i++)
      result[i] = i % 4 === 3 ? original[i]! : table[original[i]!]!;
  }
  return result;
}

async function handle(request: Request) {
  if (request.kind === 'flood') {
    const { port, seed } = request;
    try {
      if (!displayed) throw appError('image', 'Кадр ещё не готов.');
      const mask = floodFill(
        new Uint8Array(displayed.buffer, displayed.byteOffset, displayed.byteLength),
        width,
        height,
        seed,
      );
      port.postMessage(mask, [mask.data.buffer]);
    } catch {
      port.postMessage(null);
    } finally {
      port.close();
    }
    return;
  }
  if (request.kind === 'tile') {
    const { x, y, width: w, height: h, cols = w, rows = h, port } = request;
    try {
      if (
        !displayed ||
        ![x, y, w, h, cols, rows].every(Number.isSafeInteger) ||
        x < 0 ||
        y < 0 ||
        x + w > width ||
        y + h > height ||
        cols < 1 ||
        rows < 1 ||
        cols > w ||
        rows > h
      )
        throw appError('image', 'Неверные границы области.');
      const bytes = new Uint8Array(cols * rows * 4);
      // GrabCut использует центры ячеек той же сетки, что и разметка штрихов.
      for (let row = 0; row < rows; row++) {
        const sourceY = y + Math.floor(((row + 0.5) * h) / rows);
        const start = (sourceY * width + x) * 4;
        if (cols === w) {
          bytes.set(displayed.subarray(start, start + cols * 4), row * cols * 4);
          continue;
        }
        for (let col = 0; col < cols; col++) {
          const src = start + Math.floor(((col + 0.5) * w) / cols) * 4;
          const dst = (row * cols + col) * 4;
          for (let channel = 0; channel < 4; channel++)
            bytes[dst + channel] = displayed[src + channel]!;
        }
      }
      port.postMessage(bytes, [bytes.buffer]);
    } catch {
      port.postMessage(null);
    } finally {
      port.close();
    }
    return;
  }
  if ((request.kind === 'pages' || request.kind === 'open') && request.file.size > 2 ** 31)
    throw appError('image', 'Файл изображения превышает 2 ГиБ.');
  if (request.kind === 'pages') {
    const { pages, directories } = await tiffPages(request.file);
    postMessage({ kind: 'pages', pages, ...(request.withOffsets ? { directories } : {}) });
    return;
  }
  if (request.kind === 'open') {
    sampleDepth = 8;
    displayed = undefined;
    samples = undefined;
    original = undefined;
    if (request.page !== undefined) await decodePage(request.file, request.page, request.directory);
    else {
      await inspectImage(request.file);
      const image = await createImageBitmap(request.file);
      try {
        dimensions(image.width, image.height);
        width = image.width;
        height = image.height;
        const context = new OffscreenCanvas(width, height).getContext('2d')!;
        context.drawImage(image, 0, 0);
        try {
          original = context.getImageData(0, 0, width, height).data;
        } finally {
          context.canvas.width = 0;
        }
        displayed = original;
        postMessage({ kind: 'image', bitmap: image, depth: 8 }, { transfer: [image] });
        return;
      } finally {
        image.close();
      }
    }
  }
  if (!original && !samples) throw appError('image', 'Нет открытого изображения.');
  const data =
    request.kind === 'render'
      ? pixels(request.stretch, request.gamma)
      : pixels({ mode: 'auto', level: 32768, window: 65535 }, 1);
  const bitmap = await createImageBitmap(new ImageData(data, width, height));
  try {
    postMessage({ kind: 'image', bitmap, depth: sampleDepth }, { transfer: [bitmap] });
    displayed = data;
  } finally {
    bitmap.close();
  }
}

// Чтение области должно видеть последний завершённый рендер, даже при быстрой смене гаммы.
let latestRender: Request | undefined;
let pending = Promise.resolve();
if (typeof self !== 'undefined')
  self.onmessage = (event: MessageEvent<Request>) => {
    if (event.data.kind === 'render') latestRender = event.data;
    else latestRender = undefined;
    pending = pending
      .then(() =>
        event.data.kind === 'render' && latestRender && latestRender !== event.data
          ? undefined
          : handle(event.data),
      )
      .catch((error) =>
        postMessage({
          kind: 'error',
          message: isAppError(error)
            ? error.message
            : 'Не удалось декодировать изображение. Проверьте формат файла.',
        }),
      );
  };
