import { appError } from '../model/errors';
import { area, validHoles, crossesItself } from '../geometry/contours';
import { crop, hasRowEdits } from '../mask/binary';
import { dimensions } from './rle';

export function maskBudget(total = 0) {
  return (width: number, height: number) => {
    dimensions(width, height);
    total += width * height;
    if (total > 512 * 1024 * 1024)
      throw appError('format', 'Маски проекта занимают больше 512 МиБ. Разделите набор.');
    return total;
  };
}
import type { Annotation, Frame, ClassTemplate, Point } from '../model/types';

// В файле восемь бинарных пикселей занимают один байт.
export function pack(data: Uint8Array) {
  const bytes = new Uint8Array(Math.ceil(data.length / 8));
  for (let i = 0; i < data.length; i++)
    if (data[i]) bytes[i >> 3] = bytes[i >> 3]! | (1 << (i % 8));
  return bytes;
}
export function unpack(bytes: Uint8Array, length: number) {
  if (bytes.length !== Math.ceil(length / 8)) throw appError('format', 'Неверная длина маски.');
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) data[i] = (bytes[i >> 3]! >> (i % 8)) & 1;
  return data;
}
export function checkFrame(
  frame: Frame,
  template: ClassTemplate,
  comparisonLimit = 20000000,
  previous?: Frame,
) {
  const sameGeometry =
    previous?.width === frame.width &&
    previous.height === frame.height &&
    previous.annotations.length === frame.annotations.length &&
    frame.annotations.every((item, i) => item.polygons === previous.annotations[i]!.polygons);
  const layers = new Set<number>();
  const classes = new Map(template.classes.map((label) => [label.id, label]));
  const ids = new Set<string>();
  let vertices = 0;
  let scanlines = 0;
  const work = { remaining: comparisonLimit };
  function valid(ring: Point[]) {
    if (Array.isArray(ring) && ring.length <= 2000000) {
      let last = ring.at(-1);
      for (const point of ring) {
        if (!last || !point) return false;
        scanlines += Math.abs(point.y - last.y);
        if (scanlines > 32000000)
          throw appError('geometry', 'Слишком много пересечений строк изображения.');
        last = point;
      }
    }
    return (
      Array.isArray(ring) &&
      ring.length >= 3 &&
      (vertices += ring.length) <= 2000000 &&
      ring.every(
        (p) =>
          p &&
          Number.isFinite(p.x) &&
          Number.isFinite(p.y) &&
          p.x >= 0 &&
          p.y >= 0 &&
          p.x <= frame.width &&
          p.y <= frame.height,
      ) &&
      area(ring) !== 0 &&
      !crossesItself(ring, work)
    );
  }
  for (const item of frame.annotations) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      ids.has(item.id) ||
      !item.id ||
      !classes.has(item.classId) ||
      layers.has(item.zOrder) ||
      item.zOrder < 0 ||
      !Number.isInteger(item.zOrder) ||
      ![item.visible, item.locked, item.occluded, item.crowd].every(
        (v) => typeof v === 'boolean',
      ) ||
      !item.attributes ||
      typeof item.attributes !== 'object' ||
      (!item.mask && !item.polygons?.length)
    )
      throw appError('format', 'Некорректный объект в файле проекта.');
    layers.add(item.zOrder);
    ids.add(item.id);
    if (Array.isArray(item.attributes)) throw appError('format', 'Неверные атрибуты объекта.');
    for (const value of Object.values(item.attributes))
      if (typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value))
        throw appError('format', 'Неверный тип атрибута.');
    for (const field of classes.get(item.classId)!.attributes) {
      if (!Object.hasOwn(item.attributes, field.name)) continue;
      const value = item.attributes[field.name];
      const type =
        field.type === 'checkbox' ? 'boolean' : field.type === 'number' ? 'number' : 'string';
      if (
        typeof value !== type ||
        (field.type === 'select' && !field.options.includes(String(value)))
      )
        throw appError('format', 'Атрибут не соответствует классу: ' + field.name);
    }
    const m = item.mask;
    if (
      m &&
      (![m.x, m.y, m.width, m.height].every(Number.isInteger) ||
        m.x < 0 ||
        m.y < 0 ||
        m.width < 1 ||
        m.height < 1 ||
        m.x + m.width > frame.width ||
        m.y + m.height > frame.height ||
        (!hasRowEdits(m) &&
          (!(m.data instanceof Uint8Array) || m.data.length !== m.width * m.height)))
    )
      throw appError('format', 'Повреждена маска объекта.');
    if (
      !sameGeometry &&
      item.polygons &&
      (!Array.isArray(item.polygons) ||
        !item.polygons.every(
          (poly) =>
            valid(poly.outer) &&
            Array.isArray(poly.holes) &&
            poly.holes.every(valid) &&
            validHoles(poly.outer, poly.holes, undefined, work),
        ))
    )
      throw appError(
        'format',
        work.remaining < 0 ? 'Слишком сложная геометрия отверстий.' : 'Повреждён полигон.',
      );
  }
  return frame.annotations
    .map((item) => {
      if (!item.mask) return item;
      if (previous || hasRowEdits(item.mask)) return item;
      const mask = crop(item.mask);
      if (!mask.width) throw appError('format', 'Пустая маска объекта.');
      if (mask === item.mask && !item.polygons) return item;
      const copy = { ...item, mask };
      delete copy.polygons;
      return copy;
    })
    .sort((a: Annotation, b: Annotation) => a.zOrder - b.zOrder);
}
