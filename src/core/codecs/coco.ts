import { appError } from '../model/errors';
import type { Annotation, AnnotationClass, Frame, Project, Polygon } from '../model/types';
import { area, asMask } from '../geometry/contours';
import { annotation, bridge, category, frameName, points, polygonsOf } from './common';
import { dimensions, decodeRle, encodeRle, type Rle } from './rle';
import { checkFrame } from './annotations';
import { parseTemplate } from './template';

export type CocoMode = 'auto' | 'polygons' | 'rle';
type Image = { id: number; file_name: string; width: number; height: number };
type ObjectRecord = {
  id: number;
  image_id: number;
  category_id: number;
  segmentation: Rle | number[][];
  iscrowd: number;
  occluded?: boolean;
  attributes?: Annotation['attributes'];
  area: number;
  bbox: number[];
  rings?: Polygon[];
};
type Dataset = {
  images: Image[];
  annotations: ObjectRecord[];
  categories: (Partial<AnnotationClass> & { id: number; name: string })[];
};
export function exportCoco(project: Project, mode: CocoMode, compressed = true) {
  const data: Dataset = { images: [], categories: project.classTemplate.classes, annotations: [] };
  for (const [index, frame] of project.frames.entries()) {
    const { width, height } = frame;
    dimensions(width, height);
    data.images.push({ id: index + 1, width, height, file_name: frameName(frame) });
    for (const item of frame.annotations) {
      const holes = item.polygons?.some((p) => p.holes.length);
      const useRle = mode === 'rle' || (mode === 'auto' && (item.mask || item.crowd || holes));
      const base = {
        id: data.annotations.length + 1,
        image_id: index + 1,
        category_id: item.classId,
        iscrowd: Number(item.crowd),
        occluded: item.occluded,
        attributes: item.attributes,
      };
      if (useRle) {
        const mask = asMask(item);
        let count = 0;
        for (const bit of mask.data) count += bit;
        if (!count) throw appError('format', 'Объект не содержит пикселей для RLE.');
        data.annotations.push({
          ...base,
          segmentation: encodeRle(mask, width, height, compressed),
          area: count,
          bbox: [mask.x, mask.y, mask.width, mask.height],
        });
      } else {
        const polygons = polygonsOf(item),
          segmentation: number[][] = [];
        let left = width,
          top = height,
          right = 0,
          bottom = 0,
          total = 0;
        for (const poly of polygons) {
          const coords: number[] = [];
          for (const { x, y } of bridge(poly)) {
            coords.push(x, y);
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
          }
          segmentation.push(coords);
          total += Math.abs(area(poly.outer));
          for (const h of poly.holes) total -= Math.abs(area(h));
        }
        const entry: ObjectRecord = {
          ...base,
          segmentation,
          area:
            polygons.length > 1 ? asMask(item).data.reduce((sum, value) => sum + value, 0) : total,
          bbox: [left, top, right - left, bottom - top],
        };
        if (polygons.some((p) => p.holes.length)) entry.rings = polygons;
        data.annotations.push(entry);
      }
    }
  }
  return data;
}
export function importCoco(
  data: Dataset,
  reserve?: (width: number, height: number) => void,
): Project {
  const classes: AnnotationClass[] = [];
  const labels = new Map<number, AnnotationClass>();
  let next = 1;
  for (const c of data.categories) if (Number.isSafeInteger(c.id)) next = Math.max(next, c.id + 1);
  for (const c of data.categories) {
    if (!Number.isSafeInteger(c.id) || c.id < 0 || labels.has(c.id))
      throw appError('format', 'Проверьте ID категорий COCO.');
    const id = c.id || next++;

    const label = category(id, c.name);
    if (typeof c.color === 'string') label.color = c.color;
    if (c.hotkey) label.hotkey = c.hotkey;
    if (Array.isArray(c.attributes)) label.attributes = c.attributes;
    labels.set(c.id, label);
    classes.push(label);
  }
  const images = new Map<number, Frame>();
  for (const image of data.images) {
    dimensions(image.width, image.height);
    if (images.has(image.id) || typeof image.file_name !== 'string')
      throw appError('format', 'Неверная запись изображения COCO.');
    images.set(image.id, {
      id: String(image.id),
      width: image.width,
      height: image.height,
      fileName: image.file_name,
      status: 'unannotated',
      annotations: [],
    });
  }
  for (const entry of data.annotations) {
    const frame = images.get(entry.image_id),
      label = labels.get(entry.category_id);
    if (!frame || !label) throw appError('format', 'Неизвестный кадр или класс в COCO.');
    const base = {
      ...annotation(String(entry.id), label.id, frame.annotations.length),
      crowd: !!entry.iscrowd,
      occluded: !!(entry.occluded ?? entry.attributes?.occluded),
      attributes: entry.attributes ?? {},
    };

    for (const [name, value] of Object.entries(base.attributes)) {
      if (!label.attributes.some((field) => field.name === name))
        label.attributes.push({
          name,
          type:
            typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'checkbox' : 'text',
        });
    }
    const s = entry.segmentation;
    if (Array.isArray(s)) {
      const polygons = entry.rings ?? s.map((coords) => ({ outer: points(coords), holes: [] }));
      frame.annotations.push({ ...base, polygons });
    } else {
      if (!s || s.size?.[0] !== frame.height || s.size[1] !== frame.width)
        throw appError('format', 'Размер RLE не совпадает с кадром COCO.');
      frame.annotations.push({ ...base, mask: decodeRle(s, reserve) });
    }
    frame.status = 'inProgress';
  }
  const classTemplate = parseTemplate(JSON.stringify({ classes }));
  for (const frame of images.values()) checkFrame(frame, classTemplate);
  return { name: 'COCO', mode: 'instance', frames: [...images.values()], classTemplate };
}
