import { expect, test } from 'vitest';
import { blank, combine, pixel, stroke } from '../mask/binary';
import { floodFill, grabRegion, labels, restoreRegion } from '../segmentation/regions';

const seed = { kind: 'seed' as const, x: 0, y: 0, tolerance: 2, contiguous: true };
const bytes = Uint8Array.of(20, 22, 25, 20, 23, 20, 20, 24, 20);
// Различается только один канал, близкие цвета сравниваются с исходной точкой.
const rgba = Uint8Array.from([...bytes].flatMap((red) => [red, 0, 23, 255]));
test('Смежная область учитывает допуск и исключает диагональное соседство', () => {
  const mask = floodFill(rgba, 3, 3, seed);
  expect(mask).toEqual({ x: 0, y: 0, width: 2, height: 3, data: Uint8Array.of(1, 1, 1, 0, 1, 0) });
  expect(floodFill(rgba, 3, 3, { ...seed, tolerance: 0 }).width).toBe(1);
  expect(() => floodFill(rgba, 3, 3, { ...seed, x: 3 })).toThrow();
});
test('Поиск по всему изображению и вычитание выделения', () => {
  const mask = floodFill(rgba, 3, 3, { ...seed, contiguous: false });
  expect([...mask.data]).toEqual([1, 1, 0, 1, 0, 1, 1, 0, 1]);
  const right = combine(mask, floodFill(rgba, 3, 3, seed), 'subtract');
  expect(right).toEqual({ x: 2, y: 1, width: 1, height: 2, data: Uint8Array.of(1, 1) });
});
test('Связность не переходит с правого края на начало следующей строки', () => {
  const bytes = new Uint8Array(24);
  bytes[0] = bytes[4] = bytes[16] = bytes[20] = 255;
  expect(floodFill(bytes, 3, 2, { ...seed, x: 2 })).toEqual({
    x: 2,
    y: 0,
    width: 1,
    height: 1,
    data: Uint8Array.of(1),
  });
});
test('GrabCut сохраняет поля фона и не увеличивает небольшую область', () => {
  const box = { x: 2, y: 4, width: 30, height: 30 };
  const region = grabRegion(box, 80, 40);
  expect(region).toEqual({ roi: { x: 0, y: 0, width: 40, height: 40 }, cols: 40, rows: 40 });
  const data = labels(region, box, undefined);
  expect(data[0]).toBe(0);
  expect(data[4 * 40 + 2]).toBe(3);
  expect(restoreRegion(region, data)).toEqual({ ...box, data: new Uint8Array(900).fill(1) });
  expect(() => grabRegion({ ...box, width: 0 }, 80, 40)).toThrow();
});
test('Штрихи и предыдущее выделение задают четыре метки GrabCut', () => {
  const box = { x: 10, y: 15, width: 20, height: 30 },
    region = grabRegion(box, 100, 100);
  const previous = labels(region, { x: 18, y: 18, width: 4, height: 4 }, undefined);
  const fgMask = stroke([{ x: 12, y: 16 }], 1, 'circle', 100, 100);
  const bgMask = stroke([{ x: 20, y: 20 }], 1, 'circle', 100, 100);
  const data = labels(region, box, { kind: 'scribbles', fgMask, bgMask }, previous);
  expect(new Set(data)).toEqual(new Set([0, 1, 2, 3]));
  const mask = restoreRegion(region, data);
  expect(pixel(mask, 12, 16)).toBe(1);
  expect(pixel(mask, 20, 20)).toBe(0);
});
test('Большая смещённая область уменьшается до 1500 и восстанавливается по центрам пикселей', () => {
  const box = { x: 2000, y: 1000, width: 3000, height: 1200 };
  const region = grabRegion(box, 8192, 4096);
  expect(region.cols).toBe(1500);
  expect(region.rows).toBe(750);
  const fgMask = stroke([{ x: 2092, y: 1523 }], 1, 'circle', 8192, 4096);
  const data = labels(region, box, { kind: 'scribbles', fgMask, bgMask: blank() });
  expect(data.includes(1)).toBe(true);
  const result = restoreRegion(region, data);
  expect([result.x, result.y, result.width, result.height]).toEqual([2000, 1000, 3000, 1200]);
  expect(pixel(result, 2092, 1523)).toBe(1);
  expect(pixel(result, 5000, 1800)).toBe(0);
});
test('Для рамки во весь кадр требуется явная разметка фона', () => {
  const box = { x: 0, y: 0, width: 20, height: 20 };
  expect(() => labels(grabRegion(box, 20, 20), box, undefined)).toThrow(/фон/);
});
