import { insertHole } from '../core/geometry/edit';
import { create } from 'zustand';
import type { Annotation, Point, Polygon, SparseMask } from '../core/model/types';
import {
  subtractMasks,
  blank,
  crop,
  bounds,
  addMask,
  combine,
  clean,
  stroke,
  type Box,
  type Shape,
} from '../core/mask/binary';
import { area, asMask, polygonBounds, raster, vector } from '../core/geometry/contours';
import { updateFrame, useSession, toggleMode, undo } from './session';

export const tools = {
  V: 'Выбор',
  N: 'Полигон',
  B: 'Кисть',
  E: 'Ластик',
  W: 'Волшебная палочка',
  G: 'GrabCut',
  H: 'Рука',
  cut: 'Вырез полигоном',
};
export type Tool = keyof typeof tools;
type Editor = {
  tool: Tool;
  last: Tool;
  selected: string[];
  classId: number;
  size: number;
  shape: Shape;
  opacity: number;
  outline: boolean;
  epsilon: number;
  limit: number;
  points: Point[];
};
export const useEditor = create<Editor>(() => ({
  tool: 'V',
  last: 'N',
  selected: [],
  classId: 0,
  size: 25,
  shape: 'circle',
  opacity: 45,
  outline: false,
  epsilon: 0,
  limit: 16,
  points: [],
}));
const { getState, setState } = useEditor;
export function choose(tool: Tool) {
  if (tool === 'G' && getState().size > 150) setState({ size: 150 });
  if (!['H', 'V'].includes(tool)) setState({ last: tool });
  setState(
    tool === 'N' || tool === 'G' ? { tool, points: [], selected: [] } : { tool, points: [] },
  );
}
export function select(id: string, add = false) {
  const { selected } = getState();
  setState({
    selected: add
      ? selected.includes(id)
        ? selected.filter((key) => key !== id)
        : [...selected, id]
      : id
        ? [id]
        : [],
    points: [],
  });
}
function report(error: string) {
  useSession.setState({ error });
}
function context() {
  const { project, index } = useSession.getState();
  const frame = project!.frames[index]!;
  const { selected, classId } = getState();
  const classes = project!.classTemplate.classes;
  const active = frame.annotations.find((item) => item.id === selected[0]);
  return {
    frame,
    active,
    items: frame.annotations,
    label: classes.find((c) => c.id === classId) ?? classes[0],
  };
}
export function commit(items: Annotation[], affected?: Box, focus?: string) {
  const { frame } = context();
  const annotations = items.map((item, zOrder) =>
    item.zOrder === zOrder ? item : { ...item, zOrder },
  );
  const before = getState().selected;
  const selected = focus
    ? [focus]
    : before.filter((id) => annotations.some((item) => item.id === id));
  const applied = updateFrame(
    {
      ...frame,
      annotations,
      status: frame.status === 'unannotated' && annotations.length ? 'inProgress' : frame.status,
    },
    affected,
    [before, selected],
  );
  if (applied === false) return false;
  setState({
    selected,
    points: [],
  });
}
export function replace(item: Annotation) {
  const { items } = context();
  commit(items.map((entry) => (entry.id === item.id ? item : entry)));
}
export function reorder(id: string, target: number) {
  const { items } = context();
  const next = items.slice(),
    index = next.findIndex((item) => item.id === id);
  if (index < 0 || target < 0 || target >= items.length || items[index]!.locked || target === index)
    return;
  next.splice(target, 0, ...next.splice(index, 1));
  commit(next);
}
export function geometry(
  shape: { mask: SparseMask } | { polygons: Polygon[] },
  target?: Annotation,
  remove: string[] = [],
  affected?: Box,
) {
  const { items, label } = context();
  if (target?.locked || target?.visible === false) return report('Объект скрыт или заблокирован.');
  if (!label) return report('Сначала создайте класс на вкладке «Классы».');
  if ('mask' in shape && !shape.mask.width) {
    if (target) commit(items.filter((item) => item !== target && !remove.includes(item.id)));
    return;
  }
  if (target?.mask && 'mask' in shape && target.mask === shape.mask && !remove.length) return;
  const metadata = target
    ? { ...target }
    : {
        id: crypto.randomUUID(),
        classId: label.id,
        zOrder: items.length,
        attributes: {},
        visible: true,
        locked: false,
        occluded: false,
        crowd: false,
      };
  if ('mask' in metadata) delete metadata.mask;
  if ('polygons' in metadata) delete metadata.polygons;
  const item = { ...metadata, ...shape };
  const applied = commit(
    target
      ? items
          .filter((entry) => !remove.includes(entry.id))
          .map((entry) => (entry === target ? item : entry))
      : [...items, item],
    affected,
    item.id,
  );
  if (applied === false) return false;
  return true;
}
export function paint(points: Point[]) {
  const { frame, active } = context(),
    { size, shape, tool } = getState();
  if (tool === 'E' && !active) return report('Для ластика выберите объект.');
  const ink = stroke(points, size, shape, frame.width, frame.height);
  if (!ink.width) return;
  geometry(
    { mask: active ? combine(asMask(active), ink, tool === 'E' ? 'subtract' : 'union') : ink },
    active,
    [],
    ink,
  );
}
export function finish() {
  try {
    finishPolygon();
  } catch (error) {
    report(error instanceof Error ? error.message : 'Не удалось построить контур.');
  }
}
function finishPolygon() {
  const { points, tool } = getState();
  if (points.length < 3 || !area(points))
    return report('Нужны хотя бы три точки с ненулевой площадью.');
  const polygon = { outer: points, holes: [] };
  if (tool === 'cut') {
    const { active } = context();
    if (!active) return report('Выберите объект для выреза.');
    if (active.locked || !active.visible) return report('Объект скрыт или заблокирован.');
    const polygons = active.polygons && insertHole(active.polygons, points);
    if (polygons) {
      geometry({ polygons }, active);
      choose('V');
      return;
    }
    const mask = combine(asMask(active), raster([polygon]), 'subtract');
    if (active.polygons && mask.width) geometry({ polygons: vector(mask) }, active);
    else geometry({ mask }, active);
  } else geometry({ polygons: [polygon] });
  if (!getState().points.length) choose('V');
}
export function operation(
  op: 'union' | 'subtract' | 'holes' | 'spots' | 'convert' | 'delete' | 'hide' | 'lock',
) {
  const { active, items } = context(),
    { selected, epsilon, limit } = getState();
  if (!active) return;
  const group = items.filter((item) => selected.includes(item.id));
  if (op === 'lock' || op === 'hide') {
    const field = op === 'lock' ? 'locked' : 'visible';
    commit(
      items.map((item) => (group.includes(item) ? { ...item, [field]: !active[field] } : item)),
    );
    return;
  }
  if (group.some((item) => item.locked)) return report('Сначала разблокируйте выделенные объекты.');
  if (op === 'delete') {
    commit(items.filter((item) => !group.includes(item)));
    return;
  }
  if (!active.visible) return report('Сначала покажите объект.');
  let mask = op === 'union' ? blank() : asMask(active);
  if (op === 'convert') {
    if (!mask.width) return report('В полигоне нет пикселей.');
    if (active.mask) {
      try {
        geometry({ polygons: vector(mask, epsilon) }, active);
      } catch (error) {
        report(error instanceof Error ? error.message : 'Не удалось построить контур.');
      }
    } else geometry({ mask }, active);
    return;
  }
  if (op === 'spots' || op === 'holes') {
    geometry({ mask: clean(mask, limit, op === 'holes') }, active);
    return;
  }
  if (op === 'union') {
    let box: Box | undefined;
    const polygons: Polygon[] = [];
    for (const item of group) {
      if (item.mask) box = box ? bounds(box, item.mask) : item.mask;
      else for (const poly of item.polygons!) polygons.push(poly);
    }
    const extent = polygonBounds(polygons);
    if (extent) box = box ? bounds(box, extent) : extent;
    if (!box) return;
    mask = blank(box.x, box.y, box.width, box.height);
    if (polygons.length) raster(polygons, mask);
    for (const item of group) if (item.mask) addMask(mask, item.mask);
    mask = crop(mask);
  } else {
    // Растеризуем по одному объекту, чтобы не удерживать все временные маски.
    function* cuts() {
      for (const item of group) if (item !== active) yield asMask(item);
    }
    mask = subtractMasks(mask, cuts());
  }
  geometry({ mask }, active, op === 'union' ? selected.slice(1) : []);
}
export function editorUndo(redo = false) {
  const { points } = getState();
  if (!points.length) {
    const index = useSession.getState().index;
    const selected = undo(redo);
    if (selected || useSession.getState().index !== index) setState({ selected: selected ?? [] });
    return;
  }
  if (!redo) setState({ points: points.slice(0, -1) });
}
export function editorKey(event: KeyboardEvent) {
  const { code } = event,
    { points, size, tool, last } = getState();
  if (event.ctrlKey || event.metaKey) {
    if (code === 'KeyZ' || code === 'KeyY') {
      event.preventDefault();
      editorUndo(event.shiftKey || code === 'KeyY');
    }
    return;
  }
  if (code === 'Escape') {
    select('');
    return;
  }
  if (code === 'Backspace' && points.length) {
    event.preventDefault();
    setState({ points: points.slice(0, -1) });
    return;
  }
  if (
    !event.shiftKey &&
    (tool === 'N' || tool === 'cut') &&
    points.length &&
    (code === 'Enter' || code === 'KeyN')
  ) {
    event.preventDefault();
    finish();
    return;
  }
  if (code === 'KeyN' && event.shiftKey) {
    choose(last);
    return;
  }
  for (const key of ['V', 'B', 'E', 'N', 'H', 'W', 'G'] as const)
    if (code === 'Key' + key) {
      choose(key);
      return;
    }
  if (code === 'KeyM') toggleMode();
  if (code === 'KeyT') operation('hide');
  if (code === 'KeyL') operation('lock');
  if (code === 'Delete') operation('delete');
  if (code === 'BracketLeft' || code === 'BracketRight')
    setState({
      size: Math.max(
        1,
        Math.min(tool === 'G' ? 150 : 512, size + (code === 'BracketLeft' ? -1 : 1)),
      ),
    });
  if (code.startsWith('Digit')) {
    const label = useSession
      .getState()
      .project?.classTemplate.classes.find((c) => c.hotkey === code.slice(5));
    if (label) {
      setState({ classId: label.id });
      const { active } = context();
      if (tool === 'V' && active && !active.locked && active.classId !== label.id)
        replace({ ...active, classId: label.id, attributes: {} });
    }
  }
}
