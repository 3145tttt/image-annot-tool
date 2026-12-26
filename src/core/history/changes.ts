import type { Annotation, Frame, Project, Point, SparseMask } from '../model/types';
import { blank, combine, difference, type Box } from '../mask/binary';

type Meta = Omit<Annotation, 'mask'>;
type VertexEdit = {
  polygon: number;
  hole: number;
  start: number;
  removed: Point[];
  added: Point[];
};
type Edit = {
  id: string;
  before: Meta | undefined;
  after: Meta | undefined;
  xor?: SparseMask;
  vertices?: VertexEdit;
};
type FrameChange = {
  index: number;
  edits: Edit[];
  status?: [Frame['status'], Frame['status']];
};
type Step = FrameChange & {
  others?: FrameChange[];
  selection?: [string[], string[]];
  mode?: [Project['mode'], Project['mode']];
  classes?: [Project['classTemplate'], Project['classTemplate']];
};
export type History = { past: Step[]; future: Step[] };

function meta(item?: Annotation) {
  if (!item) return;
  const copy: Meta = { ...item };
  if ('mask' in copy) delete copy.mask;
  return copy;
}
function vertexDelta(a: Annotation, b: Annotation): VertexEdit | undefined {
  if (!a.polygons || !b.polygons || a.polygons.length !== b.polygons.length) return;
  let edit: VertexEdit | undefined;
  for (let polygon = 0; polygon < a.polygons.length; polygon++) {
    const first = a.polygons[polygon]!,
      second = b.polygons[polygon]!;
    if (first === second) continue;
    if (first.holes.length !== second.holes.length) return;
    for (let hole = -1; hole < first.holes.length; hole++) {
      const old = first.holes[hole] ?? first.outer,
        next = second.holes[hole] ?? second.outer;
      if (old === next) continue;
      if (edit) return;
      let start = 0,
        end = 0;
      while (start < old.length && old[start] === next[start]) start++;
      while (
        end < Math.min(old.length, next.length) - start &&
        old[old.length - end - 1] === next[next.length - end - 1]
      )
        end++;
      edit = {
        polygon,
        hole,
        start,
        removed: old.slice(start, old.length - end),
        added: next.slice(start, next.length - end),
      };
    }
  }
  return edit;
}
function frameDelta(previous: Project, next: Project, index: number, affected?: Box) {
  const a = previous.frames[index]!,
    b = next.frames[index]!;
  const step: FrameChange = { index, edits: [] };
  if (a.status !== b.status) step.status = [a.status, b.status];
  const old = new Map(a.annotations.map((item) => [item.id, item])),
    current = new Map(b.annotations.map((item) => [item.id, item]));
  for (const id of new Set([...old.keys(), ...current.keys()])) {
    const first = old.get(id),
      last = current.get(id);
    if (first === last) continue;
    const edit: Edit = { id, before: meta(first), after: meta(last) };
    if (first?.mask !== last?.mask)
      edit.xor = difference(first?.mask ?? blank(), last?.mask ?? blank(), affected);
    if (first && last && edit.before && edit.after) {
      const vertices = vertexDelta(first, last);
      if (vertices) {
        edit.vertices = vertices;
        delete edit.before.polygons;
        delete edit.after.polygons;
      }
    }
    step.edits.push(edit);
  }
  return step;
}
export function record(
  history: History,
  previous: Project,
  next: Project,
  index: number,
  affected?: Box,
  batch = false,
  selection?: [string[], string[]],
) {
  const step: Step = frameDelta(previous, next, index, affected);
  if (previous.mode !== next.mode) step.mode = [previous.mode, next.mode];
  if (previous.classTemplate !== next.classTemplate)
    step.classes = [previous.classTemplate, next.classTemplate];
  if (batch) {
    step.others = [];
    for (const [i, frame] of next.frames.entries()) {
      if (i !== index && previous.frames[i] !== frame)
        step.others.push(frameDelta(previous, next, i));
    }
  }
  if (!step.others?.length && !step.edits.length && !step.classes && !step.mode && !step.status)
    return;
  if (selection) step.selection = selection;
  history.past.push(step);
  if (history.past.length > 50) history.past.shift();
  // Сохраняем хотя бы последнюю отмену даже для крупного пакетного импорта.
  let bytes = 0;
  for (let i = history.past.length - 1; i >= 0; i--) {
    const entry = history.past[i]!;
    bytes += estimateSize(entry);
    if (bytes > 512 * 1024 * 1024) {
      history.past.splice(0, Math.min(i + 1, history.past.length - 1));
      break;
    }
  }
  history.future.length = 0;
}
export function travel(history: History, project: Project, redo: boolean) {
  const step = (redo ? history.future : history.past).pop();
  if (!step) return;
  const side = redo ? 1 : 0,
    frames = project.frames.slice();
  for (const change of [step, ...(step.others ?? [])]) {
    const frame = frames[change.index]!;
    const items = new Map(frame.annotations.map((item) => [item.id, item]));
    for (const edit of change.edits) {
      const target = redo ? edit.after : edit.before;
      if (!target) {
        items.delete(edit.id);
        continue;
      }
      const current = items.get(edit.id);
      const mask = edit.xor ? combine(current?.mask ?? blank(), edit.xor, 'xor') : current?.mask;
      let polygons = target.polygons;
      if (edit.vertices) {
        const { polygon, hole, start, removed, added } = edit.vertices;
        polygons = current!.polygons!.slice();
        const poly = polygons[polygon]!;
        const ring = poly.holes[hole] ?? poly.outer;
        const replacement = [
          ...ring.slice(0, start),
          ...(redo ? added : removed),
          ...ring.slice(start + (redo ? removed : added).length),
        ];
        const holes = poly.holes.slice();
        if (hole >= 0) holes[hole] = replacement;
        polygons[polygon] = { outer: hole < 0 ? replacement : poly.outer, holes };
      }
      if (mask?.width) items.set(edit.id, { ...target, mask });
      else if (polygons) items.set(edit.id, { ...target, polygons });
    }
    frames[change.index] = {
      ...frame,
      status: change.status?.[side] ?? frame.status,
      annotations: [...items.values()].sort((a, b) => a.zOrder - b.zOrder),
    };
  }
  (redo ? history.past : history.future).push(step);
  return {
    index: step.index,
    selection: step.selection?.[side],
    project: {
      ...project,
      frames,
      mode: step.mode?.[side] ?? project.mode,
      classTemplate: step.classes?.[side] ?? project.classTemplate,
    },
  };
}

const sizes = new WeakMap<Step, number>();
function estimateSize(entry: Step) {
  const previous = sizes.get(entry);
  if (previous !== undefined) return previous;
  let bytes = 128 + 64 * (entry.others?.length ?? 0);
  if (entry.classes) bytes += 2 * JSON.stringify(entry.classes).length;
  for (const frame of [entry, ...(entry.others ?? [])])
    for (const edit of frame.edits) {
      bytes += edit.xor?.data.byteLength ?? 0;
      // Консервативная оценка объектов, ссылок и строк. Размер кучи зависит от движка.
      bytes += 192 + 2 * edit.id.length;
      for (const shape of [edit.before, edit.after])
        if (shape)
          bytes +=
            96 +
            2 * JSON.stringify(shape.attributes).length +
            48 * Object.keys(shape.attributes).length;
      if (edit.vertices) bytes += 64 * (edit.vertices.removed.length + edit.vertices.added.length);
      if (edit.before?.polygons !== edit.after?.polygons)
        for (const shape of [edit.before, edit.after])
          for (const poly of shape?.polygons ?? []) {
            bytes += 128 + poly.outer.length * 64;
            for (const hole of poly.holes) bytes += 64 + hole.length * 64;
          }
    }
  sizes.set(entry, bytes);
  return bytes;
}
