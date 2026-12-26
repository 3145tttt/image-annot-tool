import { isAppError } from '../core/model/errors';
import { create } from 'zustand';
import { blank, combine, stroke, type Box } from '../core/mask/binary';
import { asMask, vector } from '../core/geometry/contours';
import type { Point, SparseMask } from '../core/model/types';
import type {
  ImageTileSource,
  SegmentationPrompt,
  InteractiveSegmentationProvider,
} from '../core/segmentation/types';
import { providers } from '../workers/providers';
import { useEditor, geometry, choose } from './editor';
import { useSession } from './session';

type State = {
  busy: boolean;
  ratio: number;
  status: string;
  ready: boolean;
  tolerance: number;
  contiguous: boolean;
  subtract: boolean;
  mode: 'box' | 'fg' | 'bg';
  box: Box | null;
  fg: SparseMask;
  bg: SparseMask;
  result: SparseMask | null;
  stale: boolean;
  radius: number;
  epsilon: number;
};
const empty = {
  stale: false,
  fg: blank(),
  bg: blank(),
  result: null,
  box: null,
  mode: 'box' as const,
};
export const useSegmentation = create<State>(() => ({
  ...empty,
  busy: false,
  ready: false,
  status: '',
  ratio: 0,
  tolerance: 20,
  contiguous: true,
  subtract: false,
  radius: 0,
  epsilon: 1,
}));
const { setState: set, getState: get } = useSegmentation;
let provider: InteractiveSegmentationProvider | undefined;
let idleGrab: InteractiveSegmentationProvider | undefined;
export function releaseGrab() {
  void idleGrab?.dispose();
  idleGrab = undefined;
}
export function connect(tool: 'W' | 'G', source: ImageTileSource) {
  const current =
    tool === 'G' && idleGrab
      ? idleGrab
      : tool === 'W'
        ? providers.W(!!source.flood)
        : providers.G();
  if (tool === 'G') idleGrab = undefined;
  provider = current;
  set({ ...empty, busy: true, ready: false, status: 'Запуск инструмента…', ratio: 0 });
  current
    .init((ratio, status) => {
      if (current === provider) set({ ratio, status });
    })
    .then(() => current.setImage(source))
    .then(() => {
      if (provider === current) set({ busy: false, ready: true, status: '' });
    })
    .catch((error) => {
      if (provider === current)
        set({
          busy: false,
          status: isAppError(error) ? error.message : 'Не удалось запустить инструмент.',
        });
    });
  return () => {
    provider = undefined;
    // Сохраняем инициализированный WASM до смены кадра. Занятый Worker отменяем.
    if (tool === 'G' && current.isReady() && !get().busy) idleGrab = current;
    else void current.dispose();
    set({ ...empty, busy: false, ready: false, status: '' });
  };
}
export function rectangle(a: Point, b: Point) {
  const x = Math.floor(Math.min(a.x, b.x)),
    y = Math.floor(Math.min(a.y, b.y));
  const width = Math.ceil(Math.max(a.x, b.x)) - x,
    height = Math.ceil(Math.max(a.y, b.y)) - y;
  if (width < 3 || height < 3) {
    set({ ...empty, status: 'Растяните рамку мышью вокруг объекта.' });
    return;
  }
  set({ ...empty, box: { x, y, width, height }, mode: 'fg', status: '' });
}
export function mark(points: Point[], width: number, height: number) {
  const { mode, fg, bg } = get();
  const ink = stroke(points, useEditor.getState().size, 'circle', width, height);
  set({
    fg: combine(fg, ink, mode === 'fg' ? 'union' : 'subtract'),
    bg: combine(bg, ink, mode === 'bg' ? 'union' : 'subtract'),
    stale: true,
    status: 'Штрихи изменены. Нажмите «Уточнить».',
  });
}
export async function predict(point?: Point) {
  const { box, fg, bg, tolerance, contiguous, subtract, radius, result, busy, ready } = get();
  const current = provider;
  if (!current || busy || !ready) return;
  const { project, index } = useSession.getState();
  const frame = project!.frames[index]!;
  const { selected, classId } = useEditor.getState();
  const active = frame.annotations.find((item) => item.id === selected[0]);
  const prompts: SegmentationPrompt[] = [];
  if (point) {
    if (subtract && !active) {
      set({ status: 'Для вычитания выберите объект.' });
      return;
    }
    prompts.push({
      kind: 'seed',
      x: Math.floor(point.x),
      y: Math.floor(point.y),
      tolerance,
      contiguous,
    });
  } else if (box) {
    prompts.push(
      { kind: 'box', bbox: [box.x, box.y, box.width, box.height] },
      { kind: 'scribbles', fgMask: fg, bgMask: bg },
    );
  } else return;
  set({ busy: true, status: 'Чтение пикселей…', ratio: 0.1 });
  try {
    const mask = await current.predict(prompts, { radius, refine: !!result });
    if (current !== provider || useSession.getState().busy) return;
    if (!mask.width) {
      set({ result: null, status: 'Нет выделения. Измените область или штрихи.' });
      return;
    }
    if (point) {
      if (
        useEditor.getState().selected !== selected ||
        useEditor.getState().classId !== classId ||
        useSession.getState().index !== index ||
        useSession.getState().project?.frames[index] !== frame
      ) {
        set({ status: '' });
        return;
      }
      geometry(
        { mask: active ? combine(asMask(active), mask, subtract ? 'subtract' : 'union') : mask },
        active,
        [],
        mask,
      );
      set({ status: '' });
    } else
      set({
        result: mask,
        stale: false,
        status: 'Предпросмотр. Уточните или примените результат.',
      });
  } catch (error) {
    if (current === provider)
      set({
        ready: current.isReady(),
        status:
          current.isReady() && isAppError(error)
            ? error.message
            : 'Ошибка обработки изображения. Выберите инструмент заново.',
      });
  } finally {
    if (current === provider) set({ busy: false });
  }
}
export function applyGrab(polygon: boolean) {
  const { result, epsilon } = get();
  if (!result) return;
  if (!useSession.getState().project?.classTemplate.classes.length) {
    set({ status: 'Сначала добавьте класс.' });
    return;
  }
  try {
    if (!geometry(polygon ? { polygons: vector(result, epsilon) } : { mask: result })) return;
  } catch (error) {
    set({ status: error instanceof Error ? error.message : 'Не удалось построить контур.' });
    return;
  }
  choose('V');
}
