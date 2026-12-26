import { appError } from '../model/errors';
import { blank, crop, type Box } from '../mask/binary';
import type { SparseMask } from '../model/types';
import type { SegmentationPrompt } from './types';

type Seed = Extract<SegmentationPrompt, { kind: 'seed' }>;
export function floodFill(rgba: Uint8Array, width: number, height: number, seed: Seed) {
  const { x, y, tolerance, contiguous } = seed;
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= width ||
    y >= height ||
    rgba.length !== width * height * 4
  )
    throw appError('segmentation', 'Выберите точку внутри изображения.');
  const mask = blank(0, 0, width, height);
  const start = y * width + x,
    offset = start * 4;
  const red = rgba[offset]!,
    green = rgba[offset + 1]!,
    blue = rgba[offset + 2]!;
  function matches(i: number) {
    const pos = i * 4;
    return (
      Math.abs(rgba[pos]! - red) <= tolerance &&
      Math.abs(rgba[pos + 1]! - green) <= tolerance &&
      Math.abs(rgba[pos + 2]! - blue) <= tolerance
    );
  }
  if (!contiguous) {
    for (let i = 0; i < mask.data.length; i++) if (matches(i)) mask.data[i] = 1;
    return crop(mask);
  }
  // В стеке только начала горизонтальных отрезков, соседство по четырём сторонам.
  const stack = [start];
  while (stack.length) {
    const index = stack.pop()!;
    if (mask.data[index]) continue;
    const row = index - (index % width);
    let left = index;
    while (left > row && !mask.data[left - 1] && matches(left - 1)) left--;
    let above = false,
      below = false;
    for (let i = left; i < row + width && !mask.data[i] && matches(i); i++) {
      mask.data[i] = 1;
      const up = i >= width && !mask.data[i - width] && matches(i - width);
      const down = i + width < mask.data.length && !mask.data[i + width] && matches(i + width);
      if (up && !above) stack.push(i - width);
      if (down && !below) stack.push(i + width);
      above = up;
      below = down;
    }
  }
  return crop(mask);
}

export function grabRegion(box: Box, width: number, height: number) {
  if (
    box.width < 3 ||
    box.height < 3 ||
    box.x < 0 ||
    box.y < 0 ||
    box.x + box.width > width ||
    box.y + box.height > height
  )
    throw appError('segmentation', 'Выделите прямоугольник размером от 3 × 3 пикселей.');
  // Поля вокруг объекта дают GrabCut образцы гарантированного фона.
  const margin = Math.max(8, Math.ceil(Math.max(box.width, box.height) * 0.1));
  const x = Math.max(0, box.x - margin),
    y = Math.max(0, box.y - margin);
  const roi = {
    x,
    y,
    width: Math.min(width, box.x + box.width + margin) - x,
    height: Math.min(height, box.y + box.height + margin) - y,
  };
  const scale = Math.min(1, 1500 / Math.max(roi.width, roi.height));
  return {
    roi,
    cols: Math.max(1, Math.round(roi.width * scale)),
    rows: Math.max(1, Math.round(roi.height * scale)),
  };
}
export type Region = ReturnType<typeof grabRegion>;
export function labels(
  region: Region,
  box: Box,
  marks: Extract<SegmentationPrompt, { kind: 'scribbles' }> | undefined,
  previous?: Uint8Array,
) {
  const { roi, cols, rows } = region;
  const data = new Uint8Array(rows * cols);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const px = roi.x + Math.floor(((x + 0.5) * roi.width) / cols),
        py = roi.y + Math.floor(((y + 0.5) * roi.height) / rows);
      if (px >= box.x && px < box.x + box.width && py >= box.y && py < box.y + box.height)
        data[y * cols + x] = previous && !(previous[y * cols + x]! & 1) ? 2 : 3;
    }
  // Проецируем каждый штрих вперёд, чтобы тонкие линии не потерялись при уменьшении.
  function mark(mask: SparseMask, value: number) {
    for (let i = 0; i < mask.data.length; i++)
      if (mask.data[i]) {
        const x = Math.floor(((mask.x + (i % mask.width) - roi.x + 0.5) * cols) / roi.width);
        const y = Math.floor(
          ((mask.y + Math.floor(i / mask.width) - roi.y + 0.5) * rows) / roi.height,
        );
        if (x >= 0 && x < cols && y >= 0 && y < rows) data[y * cols + x] = value;
      }
  }
  if (marks) {
    mark(marks.fgMask, 1);
    mark(marks.bgMask, 0);
  }
  let foreground = 0;
  for (const value of data) foreground += value & 1;
  if (foreground < 5 || data.length - foreground < 5)
    throw appError(
      'segmentation',
      'Оставьте вокруг объекта фон или добавьте штрихи объекта и фона.',
    );
  return data;
}
export function restoreRegion(region: Region, data: Uint8Array) {
  const { roi, cols, rows } = region;
  const mask = blank(roi.x, roi.y, roi.width, roi.height);
  for (let y = 0; y < roi.height; y++) {
    const row = Math.floor(((y + 0.5) * rows) / roi.height) * cols;
    for (let x = 0; x < roi.width; x++)
      mask.data[y * roi.width + x] = data[row + Math.floor(((x + 0.5) * cols) / roi.width)]! & 1;
  }
  return crop(mask);
}
