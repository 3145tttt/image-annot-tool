import { appError } from '../model/errors';
import type { Frame, Point, Project } from '../model/types';
import type { Imported } from './archive';
import { frameName, stem } from './common';
import { checkFrame } from './annotations';
import { parseTemplate } from './template';

export type Mapping = { frames: number[]; classes: number[] };
export function suggestMapping(incoming: Imported, target: Project): Mapping {
  // Совпадение по короткому имени допустимо, только если оно однозначно.
  const exact = new Map<string, number>(),
    paths = new Map<string, number>(),
    baseNames = new Map<string, number>();
  function add(map: Map<string, number>, key: string, index: number) {
    map.set(key, map.has(key) ? -1 : index);
  }
  for (const [index, frame] of target.frames.entries()) {
    const name = frameName(frame);
    const path = stem(name).toLowerCase();
    add(exact, name, index);
    add(paths, path, index);
    add(baseNames, path.split('/').at(-1)!, index);
  }
  const frames = incoming.project.frames.map((frame) => {
    const name = frameName(frame).replaceAll('\\', '/');
    const path = stem(name).toLowerCase();
    return exact.get(name) ?? paths.get(path) ?? baseNames.get(path.split('/').at(-1)!) ?? -1;
  });
  const namesById = new Map<number, string>();
  const byName = new Map<string, number>();
  const byColor = new Map<string, number>();
  for (const { id, name, color } of target.classTemplate.classes) {
    namesById.set(id, name);
    byName.set(name, byName.has(name) ? -2 : id);
    if (incoming.format === 'rgb') {
      const key = color.toLowerCase();
      byColor.set(key, byColor.has(key) ? -2 : id);
    }
  }
  const classes = incoming.project.classTemplate.classes.map(({ id, name, color }, index) => {
    if (incoming.format === 'id' || incoming.format === 'rgb') {
      const pixel =
        incoming.format === 'rgb'
          ? byColor.get(color.toLowerCase())
          : namesById.has(id)
            ? id
            : undefined;
      if (incoming.pngNamedClasses !== undefined && index >= incoming.pngNamedClasses)
        return pixel ?? -1;
      const named = byName.get(name);
      if (named !== undefined && pixel !== undefined && named !== pixel) return -2;
      return pixel ?? named ?? -1;
    }
    if (namesById.get(id) === name) return id;
    return byName.get(name) ?? -1;
  });
  return { frames, classes };
}
export function mergeImport(incoming: Imported, target: Project, mapping: Mapping, add: boolean) {
  const classes = target.classTemplate.classes.slice();
  const byId = new Map<number, number>();
  const reserved = new Set(incoming.project.classTemplate.classes.map((c) => c.id));
  const used = new Set(classes.map((c) => c.id)),
    keys = new Set(classes.map((c) => c.hotkey));
  let next = 1;
  for (const [index, label] of incoming.project.classTemplate.classes.entries()) {
    const id = mapping.classes[index];
    if (id === 0) continue;
    if (id === -1) {
      if (target.classTemplate.locked)
        throw appError(
          'format',
          'Шаблон заблокирован. Сопоставьте классы или разблокируйте шаблон.',
        );
      while (used.has(next) || reserved.has(next)) next++;
      const copy = { ...label, id: used.has(label.id) ? next : label.id };
      if (keys.has(copy.hotkey)) delete copy.hotkey;
      keys.add(copy.hotkey);
      used.add(copy.id);
      classes.push(copy);
      byId.set(label.id, copy.id);
    } else if (id && used.has(id)) byId.set(label.id, id);
    else throw appError('format', 'Выберите соответствие для каждого класса.');
  }
  const classTemplate = parseTemplate(JSON.stringify({ ...target.classTemplate, classes }));
  const frames = target.frames.slice();
  const normalizedFrames = new Set(incoming.normalizedFrames);
  const matched = new Set<number>();
  for (const [i, source] of incoming.project.frames.entries()) {
    const index = mapping.frames[i] ?? -1;
    if (index < 0) continue;
    const frame = frames[index];
    if (!frame || matched.has(index))
      throw appError('format', 'Одному кадру назначены разные файлы. Уточните сопоставление.');
    matched.add(index);
    const normalized = normalizedFrames.has(source.id);
    if (!normalized && (frame.width !== source.width || frame.height !== source.height))
      throw appError('format', 'Размеры не совпадают: ' + source.fileName + ' и ' + frame.fileName);
    const annotations = add ? frame.annotations.slice() : [];
    const ids = new Set(annotations.map((item) => item.id));
    const scale = (p: Point) => ({ x: p.x * frame.width, y: p.y * frame.height });
    for (const item of source.annotations) {
      const classId = byId.get(item.classId);
      if (!classId) continue;
      let id = item.id,
        suffix = 1;
      while (ids.has(id)) id = item.id + '-' + suffix++;
      ids.add(id);
      const copy = { ...item, id, classId, zOrder: annotations.length };
      if (normalized && item.polygons)
        copy.polygons = item.polygons.map((poly) => ({
          outer: poly.outer.map(scale),
          holes: poly.holes.map((h) => h.map(scale)),
        }));
      annotations.push(copy);
    }
    const updated: Frame = {
      ...frame,
      annotations,
      status: add
        ? annotations.length > frame.annotations.length
          ? 'inProgress'
          : frame.status
        : source.status,
    };
    checkFrame(updated, classTemplate);
    frames[index] = updated;
  }
  if (!matched.size) throw appError('format', 'Сопоставьте хотя бы один кадр.');
  return { ...target, classTemplate, frames };
}
