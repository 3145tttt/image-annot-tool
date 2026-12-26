import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { annotation } from '../core/codecs/common';
import type { Frame, Project } from '../core/model/types';

const frame: Frame = {
  id: 'x',
  fileName: 'x.png',
  width: 100,
  height: 100,
  status: 'done',
  annotations: [
    {
      ...annotation('a', 1, 0),
      mask: { x: 10, y: 15, width: 3, height: 3, data: Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1) },
    },
    {
      ...annotation('b', 2, 1),
      polygons: [
        {
          outer: [
            { x: 10, y: 15 },
            { x: 13, y: 15 },
            { x: 13, y: 18 },
          ],
          holes: [],
        },
      ],
    },
    {
      ...annotation('c', 1, 2),
      visible: false,
      mask: { x: 1, y: 1, width: 1, height: 1, data: Uint8Array.of(1) },
    },
  ],
};
const project: Project = {
  name: 'Набор',
  mode: 'instance',
  frames: [frame],
  classTemplate: {
    classes: [
      { id: 1, name: 'Ядро', color: '#112233', attributes: [] },
      { id: 2, name: 'Клетка', color: '#00ffee', attributes: [] },
    ],
  },
};
let render: typeof import('./edit').render;
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('Path2D', function () {
    return { moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn() };
  });
  const { useEditor } = await import('../store/editor');
  useEditor.setState({ opacity: 30 });
  ({ render } = await import('./edit'));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

test.each(['instance', 'semantic'] as const)(
  'Заливка %s соблюдает Z-order, непрозрачность и дырки, пропускает скрытые объекты',
  (mode) => {
    const colors: string[] = [];
    const context = {
      canvas: { height: 100 },
      save: vi.fn(),
      restore: vi.fn(),
      resetTransform: vi.fn(),
      getTransform: () => ({ a: 1, d: 1, e: 0, f: 0 }),
      fillStyle: '',
      globalAlpha: 0,
      fillRect: vi.fn(function (this: { fillStyle: string }) {
        if (!colors.length) colors.push(this.fillStyle);
      }),
      fill: vi.fn(function (
        this: { fillStyle: string },
        path: { closePath: () => void },
        rule: string,
      ) {
        colors.push(this.fillStyle);
        expect(rule).toBe('evenodd');
        expect(path.closePath).toHaveBeenCalledTimes(colors.length === 1 ? 2 : 1);
      }),
    };
    const canvas: Partial<HTMLCanvasElement> = { getContext: vi.fn().mockReturnValue(context) };
    render(canvas as HTMLCanvasElement, { ...project, mode }, frame, 1, true, []);
    expect(context.fillRect.mock.calls).toEqual([
      [10, 15, 3, 1],
      [10, 16, 1, 1],
      [12, 16, 1, 1],
      [10, 17, 3, 1],
    ]);
    expect(colors).toEqual(['#112233', '#00ffee']);
    expect(context.globalAlpha).toBe(mode === 'semantic' ? 1 : 0.3);
  },
);

test('В карте классов обводится выбранный объект, маркеры вершин сохраняют размер на экране', () => {
  const context = { stroke: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), lineWidth: 0 };
  const canvas: Partial<HTMLCanvasElement> = { getContext: vi.fn().mockReturnValue(context) };
  render(canvas as HTMLCanvasElement, { ...project, mode: 'semantic' }, frame, 2, false, ['b']);
  expect(context.stroke).toHaveBeenCalledOnce();
  expect(context.lineWidth).toBe(1);
  expect(context.fillRect).toHaveBeenCalledTimes(3);
  expect(context.strokeRect).toHaveBeenCalledWith(8.25, 13.25, 3.5, 3.5);
});
test('Контур маски с отверстием обрабатывает только видимые строки', () => {
  const context = {
    canvas: { width: 100, height: 1 },
    getTransform: () => ({ a: 1, d: 1, e: 0, f: -16 }),
    stroke: vi.fn(),
  };
  const canvas: Partial<HTMLCanvasElement> = { getContext: vi.fn().mockReturnValue(context) };
  render(
    canvas as HTMLCanvasElement,
    project,
    { ...frame, annotations: [frame.annotations[0]!] },
    1,
    false,
    [],
  );
  expect(context.stroke).toHaveBeenCalledTimes(3);
});

test('Растры составных полигонов не остаются в кеше после смены кадра', async () => {
  const contours = await import('../core/geometry/contours');
  const spy = vi.spyOn(contours, 'raster');
  const poly = frame.annotations[1]!.polygons![0]!;
  const first = { ...frame, annotations: [{ ...annotation('a', 1, 0), polygons: [poly, poly] }] };
  const context = {
    canvas: { width: 100, height: 100 },
    save: vi.fn(),
    restore: vi.fn(),
    resetTransform: vi.fn(),
    getTransform: () => ({ a: 1, d: 1, e: 0, f: 0 }),
    fillRect: vi.fn(),
  };
  const canvas: Partial<HTMLCanvasElement> = { getContext: vi.fn().mockReturnValue(context) };
  for (const current of [first, { ...frame, annotations: [] }, first])
    render(canvas as HTMLCanvasElement, project, current, 1, true, []);
  expect(spy).toHaveBeenCalledTimes(2);
  spy.mockRestore();
});

test('Два слоя и небольшой сдвиг на 8192² используют один локальный растр', async () => {
  const contours = await import('../core/geometry/contours');
  const spy = vi.spyOn(contours, 'raster');
  const poly = frame.annotations[1]!.polygons![0]!;
  const far = { outer: poly.outer.map((p) => ({ x: p.x + 8100, y: p.y + 8100 })), holes: [] };
  const large = {
    ...frame,
    width: 8192,
    height: 8192,
    annotations: [{ ...annotation('a', 1, 0), polygons: [poly, far] }],
  };
  let offset = 0;
  const context = {
    canvas: { width: 100, height: 100 },
    save: vi.fn(),
    restore: vi.fn(),
    resetTransform: vi.fn(),
    getTransform: () => ({ a: 1, d: 1, e: offset, f: 0 }),
    fillRect: vi.fn(),
    stroke: vi.fn(),
  };
  const canvas: Partial<HTMLCanvasElement> = { getContext: vi.fn().mockReturnValue(context) };
  try {
    render(canvas as HTMLCanvasElement, project, large, 1, true, []);
    render(canvas as HTMLCanvasElement, project, large, 1, false, []);
    offset = -5;
    render(canvas as HTMLCanvasElement, project, large, 1, true, []);
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.results[0]!.value.data.byteLength).toBeLessThan(1024 * 1024);
    expect(context.fillRect).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
