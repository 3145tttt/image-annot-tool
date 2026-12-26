import { appError } from '../model/errors';
import { area, vector, inside, intersects } from '../geometry/contours';
import type { Annotation, AnnotationClass, Frame, Point, Polygon } from '../model/types';
export function annotation(id: string, classId: number, zOrder: number) {
  return {
    id,
    classId,
    zOrder,
    visible: true,
    locked: false,
    occluded: false,
    crowd: false,
    attributes: {},
  };
}
export function category(id: number, name: string): AnnotationClass {
  return {
    id,
    name,
    color: `#${((id * 2654435761) >>> 8).toString(16).padStart(6, '0')}`,
    attributes: [],
  };
}
export function polygonsOf(item: Annotation) {
  return item.polygons ?? vector(item.mask!);
}
export function stem(path: string) {
  return path.replace(/\.[^/.]+$/, '');
}
export function frameName(frame: Frame) {
  return frame.pageIndex === undefined
    ? frame.fileName
    : stem(frame.fileName) + '__page_' + (frame.pageIndex + 1) + '.png';
}
export function points(numbers: number[]) {
  if (numbers.length < 6 || numbers.length % 2)
    throw appError('format', 'Контур должен содержать минимум три пары координат.');
  const ring: Point[] = [];
  for (let i = 0; i < numbers.length; i += 2) {
    const x = numbers[i]!,
      y = numbers[i + 1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw appError('format', 'Некорректные координаты полигона.');
    ring.push({ x, y });
  }
  return ring;
}
export function bridge(poly: Polygon) {
  let budget = 20000000;
  let ring = poly.outer.slice();
  for (const hole of poly.holes) {
    if ((budget -= ring.length * hole.length) < 0)
      throw appError(
        'geometry',
        'Слишком много рёбер для перемычек. Выберите RLE или упростите контур.',
      );
    // Возвращаемся тем же отрезком, чтобы перемычка не добавляла площадь.
    const inner = area(hole) * area(poly.outer) > 0 ? hole.slice().reverse() : hole;
    let a = 0,
      b = 0,
      best = Infinity;
    for (const [i, p] of ring.entries())
      for (const [j, q] of inner.entries()) {
        const distance = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
        if (distance < best) {
          const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
          let blocked = false;
          for (const boundary of [ring, ...poly.holes]) {
            if ((budget -= boundary.length) < 0)
              throw appError('geometry', 'Слишком много рёбер для перемычек.');
            let start = boundary.at(-1)!;
            for (const end of boundary) {
              if (
                start !== p &&
                end !== p &&
                start !== q &&
                end !== q &&
                intersects([p, q], [start, end])
              ) {
                blocked = true;
                break;
              }
              start = end;
            }
            if (blocked) break;
          }
          if (blocked || !inside(poly.outer, mid) || poly.holes.some((h) => inside(h, mid)))
            continue;
          best = distance;
          a = i;
          b = j;
        }
      }
    if (!Number.isFinite(best))
      throw appError('geometry', 'Нет безопасной перемычки. Выберите другой способ экспорта.');
    ring = [...ring.slice(0, a + 1), ...inner.slice(b), ...inner.slice(0, b + 1), ...ring.slice(a)];
  }
  return ring;
}
