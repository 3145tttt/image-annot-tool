import { parse } from 'yaml';
import { appError } from '../model/errors';
import type { Frame, Point, Polygon, AnnotationClass } from '../model/types';
import { annotation, bridge, category, polygonsOf, points } from './common';
import { dimensions } from './rle';
export type Holes = 'bridge' | 'fill' | 'cancel';
export function yoloYaml(classes: AnnotationClass[]) {
  return [
    'path: .',
    'train: images',
    'val: images',
    'nc: ' + classes.length,
    'names: ' + JSON.stringify(classes.map((c) => c.name)),
    '',
  ].join('\n');
}
export function readNames(yaml: string) {
  const invalid = appError(
    'format',
    'Проверьте список names в data.yaml. Индексы должны идти от нуля подряд.',
  );
  let document: unknown;
  try {
    document = parse(yaml, { maxAliasCount: 0, schema: 'failsafe', logLevel: 'error' });
  } catch {
    throw invalid;
  }
  if (!document || typeof document !== 'object' || !('names' in document)) throw invalid;
  const names = document.names;
  if (!names || typeof names !== 'object') throw invalid;
  const count = Object.keys(names).length;
  if (!count) throw invalid;
  const classes: AnnotationClass[] = [];
  for (let index = 0; index < count; index++) {
    const name: unknown = Reflect.get(names, String(index));
    if (typeof name !== 'string' || !name.trim()) throw invalid;
    classes.push(category(index + 1, name));
  }
  return classes;
}
export function exportYolo(frame: Frame, classes: AnnotationClass[], strategy: Holes) {
  dimensions(frame.width, frame.height);
  const lines: string[] = [],
    groups: number[] = [];
  for (const item of frame.annotations) {
    const index = classes.findIndex((c) => c.id === item.classId);
    if (index < 0) throw appError('format', 'Неизвестный класс объекта YOLO.');
    const polygons = polygonsOf(item);
    groups.push(polygons.length);
    for (const poly of polygons) {
      if (poly.holes.length && strategy === 'cancel')
        throw Object.assign(
          appError('format', 'В объектах есть отверстия. Выберите способ экспорта YOLO.'),
          {
            code: 'holes' as const,
          },
        );
      const values = [index];
      for (const p of strategy === 'bridge' ? bridge(poly) : poly.outer)
        values.push(p.x / frame.width, p.y / frame.height);
      lines.push(values.join(' '));
    }
  }
  return { text: lines.join('\n'), groups };
}
function unbridge(outer: Point[]): Polygon {
  const holes: Point[][] = [];
  // Встречная пара одинаковых рёбер ограничивает вложенный контур.
  const ring: Point[] = [];
  const seen = new Map<string, number>();
  const keys: string[] = [];
  for (let i = 0; i < outer.length - 1; i++) {
    const a = outer[i]!,
      b = outer[i + 1]!;
    const start = seen.get([b.x, b.y, a.x, a.y].join(','));
    if (start !== undefined && ring.length - start >= 4 && start + outer.length - i - 1 >= 3) {
      holes.push(ring.slice(start + 1));
      // Удаляем только пройденную петлю. Следующая точка повторяет начало перемычки.
      while (keys.length > start) seen.delete(keys.pop()!);
      ring.length = start;
      continue;
    }
    const key = [a.x, a.y, b.x, b.y].join(',');
    seen.set(key, ring.length);
    keys.push(key);
    ring.push(a);
  }
  ring.push(outer[outer.length - 1]!);
  return { outer: ring, holes };
}
export function importYolo(
  text: string,
  frame: Frame,
  classes: AnnotationClass[],
  groups?: number[],
): Frame {
  dimensions(frame.width, frame.height);
  const result: Frame = { ...frame, annotations: [], status: 'unannotated' };
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let pos = 0;
  for (const count of groups ?? lines.map(() => 1)) {
    if (!Number.isInteger(count) || count <= 0 || pos + count > lines.length)
      throw appError('format', 'Ошибка группировки контуров YOLO.');
    const polygons: Polygon[] = [];
    let id = 0;
    for (let i = 0; i < count; i++) {
      const values = lines[pos++]!.split(/\s+/).map(Number);
      const label = classes[values.shift()!];
      if (!label || (id && id !== label.id))
        throw appError('format', 'Некорректный номер класса YOLO.');
      id = label.id;
      const coords = values.map((n, k) => {
        if (!Number.isFinite(n) || n < 0 || n > 1)
          throw appError('format', 'Координата YOLO вне диапазона от 0 до 1.');
        const value = n * (k % 2 ? frame.height : frame.width);
        return Math.abs(value - Math.round(value)) < 1e-10 ? Math.round(value) : value;
      });
      const outer = points(coords);
      polygons.push(unbridge(outer));
    }
    result.annotations.push({
      ...annotation(String(pos), id, result.annotations.length),
      polygons,
    });
    result.status = 'inProgress';
  }
  if (pos !== lines.length) throw appError('format', 'Число строк YOLO не совпадает с описанием.');
  return result;
}
