import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { annotation, category } from '../core/codecs/common';
import { pixel } from '../core/mask/binary';
import type { Project } from '../core/model/types';

let editor: typeof import('./editor');
let session: typeof import('./session');
beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  session = await import('./session');
  editor = await import('./editor');
  const project: Project = {
    name: 'Тест',
    mode: 'instance',
    classTemplate: { classes: [category(1, 'Ядро'), { ...category(2, 'Клетка'), hotkey: '2' }] },
    frames: [
      { id: '1', fileName: '1.png', width: 16, height: 16, status: 'unannotated', annotations: [] },
    ],
  };
  session.useSession.setState({
    project,
    source: { name: project.name, files: new Map(), demo: true },
  });
  editor.useEditor.setState({ size: 1 });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function frame() {
  return session.useSession.getState().project!.frames[0]!;
}
function key(code: string, options: KeyboardEventInit = {}) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { code }, options);
  editor.editorKey(event as KeyboardEvent);
  return event.defaultPrevented;
}
const square = [
  { x: 2, y: 2 },
  { x: 12, y: 2 },
  { x: 12, y: 12 },
  { x: 2, y: 12 },
];

test('Кисть создаёт один объект, ластик стирает его полностью, отмена и повтор работают', () => {
  key('KeyB');
  editor.paint([{ x: 1, y: 2 }]);
  editor.paint([{ x: 3, y: 2 }]);
  const painted = structuredClone(frame());
  expect(painted.status).toBe('inProgress');
  expect(painted.annotations).toHaveLength(1);
  expect(painted.annotations[0]?.mask?.data).toEqual(Uint8Array.of(1, 0, 1));
  key('KeyE');
  editor.paint([
    { x: 1, y: 2 },
    { x: 3, y: 2 },
  ]);
  expect(frame().annotations).toEqual([]);
  expect(editor.useEditor.getState().selected).toEqual([]);
  expect(key('KeyZ', { ctrlKey: true })).toBe(true);
  expect(frame()).toEqual(painted);
  key('KeyZ', { metaKey: true, shiftKey: true });
  expect(frame().annotations).toEqual([]);
});

test('Черновик полигона поддерживает Backspace, Undo и Esc без изменения кадра', () => {
  key('KeyN');
  editor.useEditor.setState({ points: square });
  key('Backspace');
  key('KeyZ', { ctrlKey: true });
  expect(editor.useEditor.getState().points).toEqual(square.slice(0, 2));
  key('Enter');
  expect(session.useSession.getState().error).toMatch(/три точки/);
  key('Escape');
  expect(editor.useEditor.getState()).toMatchObject({ points: [], tool: 'N' });
  expect(frame().annotations).toEqual([]);
});

test('Вырез и преобразования полигон → маска → полигон обратимы в истории', () => {
  key('KeyN');
  editor.useEditor.setState({ points: square });
  key('Enter');
  expect(editor.useEditor.getState().tool).toBe('V');
  const original = structuredClone(frame());
  editor.choose('cut');
  const hole = square.map((p) => ({ x: p.x / 2 + 3, y: p.y / 2 + 3 }));
  editor.useEditor.setState({ points: hole });
  key('KeyN');
  expect(frame().annotations[0]?.polygons?.[0]?.holes).toEqual([hole]);
  editor.operation('convert');
  const mask = frame().annotations[0]!.mask!;
  expect(pixel(mask, 3, 3)).toBe(1);
  expect(pixel(mask, 5, 5)).toBe(0);
  editor.operation('convert');
  expect(frame().annotations[0]?.polygons?.[0]?.holes).toHaveLength(1);
  for (let step = 0; step < 3; step++) session.undo();
  expect(frame()).toEqual(original);
});

test('Блокировка защищает от удаления, перекраски и мазков, скрытие защищает геометрию', () => {
  editor.commit([
    {
      ...annotation('a', 1, 0),
      polygons: [{ outer: square, holes: [] }],
      attributes: { вид: 'А' },
    },
  ]);
  editor.select('a');
  key('KeyL');
  const locked = structuredClone(frame());
  key('Delete');
  key('Digit2');
  key('KeyB');
  editor.paint([{ x: 0, y: 0 }]);
  expect(frame()).toEqual(locked);
  key('KeyL');
  key('KeyT');
  editor.paint([{ x: 0, y: 0 }]);
  expect(frame().annotations[0]).toMatchObject({
    visible: false,
    polygons: [{ outer: square, holes: [] }],
  });
  key('KeyT');
  key('KeyV');
  key('Digit2');
  expect(frame().annotations[0]).toMatchObject({ classId: 2, attributes: {} });
  session.undo();
  expect(frame().annotations[0]).toMatchObject({ classId: 1, attributes: { вид: 'А' } });
});

test.each(['union', 'subtract'] as const)(
  'Порядок выделения определяет основной объект при %s',
  (operation) => {
    key('KeyB');
    editor.paint([
      { x: 2, y: 2 },
      { x: 3, y: 2 },
    ]);
    key('Escape');
    editor.paint([
      { x: 3, y: 2 },
      { x: 4, y: 2 },
    ]);
    const [first, second] = frame().annotations;
    editor.reorder(second!.id, 0);
    expect(frame().annotations.map((item) => [item.id, item.zOrder])).toEqual([
      [second!.id, 0],
      [first!.id, 1],
    ]);
    const before = structuredClone(frame());
    editor.select(first!.id);
    editor.select(second!.id, true);
    editor.operation(operation);
    const items = frame().annotations;
    expect(items).toHaveLength(operation === 'union' ? 1 : 2);
    const result = items.find((item) => item.id === first!.id)!.mask!;
    expect(result.data).toEqual(operation === 'union' ? Uint8Array.of(1, 1, 1) : Uint8Array.of(1));
    expect(result.x).toBe(2);
    if (operation === 'subtract') expect(items[0]).toEqual(before.annotations[0]);
    session.undo();
    expect(frame()).toEqual(before);
  },
);

test('Повтор инструмента и крайние размеры кисти с клавиатуры', () => {
  key('KeyB');
  key('KeyV');
  key('KeyN', { shiftKey: true });
  key('BracketLeft');
  expect(editor.useEditor.getState()).toMatchObject({ size: 1, tool: 'B' });
  editor.useEditor.setState({ size: 512 });
  key('BracketRight');
  expect(editor.useEditor.getState().size).toBe(512);
});

test('Повтор действия не стирает вершину, Shift+N не сохраняет полигон', () => {
  editor.choose('N');
  editor.useEditor.setState({ points: square });
  key('KeyZ', { ctrlKey: true, shiftKey: true });
  expect(editor.useEditor.getState().points).toEqual(square);
  key('KeyN', { shiftKey: true });
  expect(frame().annotations).toHaveLength(0);
});
test('Штрих GrabCut ограничен диапазоном ползунка', () => {
  editor.useEditor.setState({ size: 400 });
  editor.choose('G');
  key('BracketRight');
  expect(editor.useEditor.getState().size).toBe(150);
});

test('После повтора первого мазка кисть продолжает восстановленный объект', () => {
  key('KeyB');
  editor.paint([{ x: 1, y: 2 }]);
  const id = frame().annotations[0]!.id;
  key('KeyZ', { ctrlKey: true });
  expect(editor.useEditor.getState().selected).toEqual([]);
  key('KeyZ', { ctrlKey: true, shiftKey: true });
  editor.paint([{ x: 3, y: 2 }]);
  expect(frame().annotations).toHaveLength(1);
  expect(editor.useEditor.getState().selected).toEqual([id]);
  expect(pixel(frame().annotations[0]!.mask!, 3, 2)).toBe(1);
});
