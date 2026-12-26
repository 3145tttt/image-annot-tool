import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { blank, pixel } from '../core/mask/binary';
import { grabRegion } from '../core/segmentation/regions';

const post = vi.fn();
beforeEach(async () => {
  vi.resetModules();
  post.mockClear();
  vi.stubGlobal('self', {});
  vi.stubGlobal('postMessage', post);
  await import('./segmentation');
});
afterEach(() => vi.unstubAllGlobals());

test('Палочка работает без OpenCV и передаёт буфер результата', async () => {
  await self.onmessage({ data: { kind: 'init', grab: false } });
  expect(post).toHaveBeenCalledWith({ ready: true });
  await self.onmessage({
    data: {
      kind: 'flood',
      width: 3,
      height: 1,
      rgba: Uint8Array.of(0, 0, 0, 255, 50, 50, 50, 255, 51, 50, 50, 255),
      seed: { kind: 'seed', x: 1, y: 0, tolerance: 1, contiguous: true },
    },
  });
  const [{ mask }, options] = post.mock.lastCall;
  expect(mask).toEqual({ x: 1, y: 0, width: 2, height: 1, data: Uint8Array.of(1, 1) });
  expect(options.transfer[0]).toBe(mask.data.buffer);
});

test('При отсутствии OpenCV обработчик сообщает об ошибке запуска', async () => {
  await self.onmessage({ data: { kind: 'init', grab: true } });
  expect(post).toHaveBeenCalledWith({
    error: expect.stringMatching(/Не найдена библиотека OpenCV/),
  });
});

test('Локальный WASM выделяет объект, учитывает штрихи и уточняет с морфологией', async () => {
  // UMD-сборка загружается в отдельном контексте без CommonJS, как в классическом Worker.
  const scope = { console, performance, setTimeout, clearTimeout };
  runInNewContext(readFileSync('public/opencv.js', 'utf8'), scope);
  self.cv = scope.cv;
  await self.onmessage({ data: { kind: 'init', grab: true } });
  expect(post).toHaveBeenLastCalledWith({ ready: true });
  const box = { x: 18, y: 14, width: 24, height: 20 };
  const region = grabRegion(box, 64, 48);
  const { roi } = region;
  const rgba = new Uint8Array(roi.width * roi.height * 4);
  for (let y = 16; y < 32; y++) {
    for (let x = 20; x < 40; x++) {
      const offset = ((y - roi.y) * roi.width + x - roi.x) * 4;
      rgba.set([230, 120, 80, 255], offset);
    }
  }
  const job = { kind: 'grab', region, box, rgba, radius: 0, refine: false };
  await self.onmessage({ data: job });
  const first = post.mock.lastCall[0].mask;
  expect(first).toMatchObject({ x: 20, y: 16, width: 20, height: 16 });
  expect(first.data.every((value) => value === 1)).toBe(true);
  const fgMask = blank(26, 22, 1, 1);
  const bgMask = blank(32, 24, 1, 1);
  fgMask.data.fill(1);
  bgMask.data.fill(1);
  await self.onmessage({
    data: { ...job, radius: 1, refine: true, marks: { kind: 'scribbles', fgMask, bgMask } },
  });
  const refined = post.mock.lastCall[0].mask;
  expect(pixel(refined, 26, 22)).toBe(1);
  expect(pixel(refined, 32, 24)).toBe(0);
  expect(pixel(refined, 34, 24)).toBe(1);
  expect(pixel(refined, 19, 20)).toBe(0);
}, 15000);
