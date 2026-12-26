import { afterEach, expect, test, vi } from 'vitest';
import { Viewer } from './Viewer';
import type { Frame, Project } from '../core/model/types';

const gesture = { current: true };
const dispose: (() => void)[] = [];
vi.mock('./ToolHint', () => ({ ToolHint: vi.fn() }));
vi.mock('./useImage', () => ({ useImage: () => ({ ready: false }) }));
vi.mock('./edit', () => ({
  useDrawing: () => ({
    gesture,
    cancel: () => {
      gesture.current = false;
    },
    preview: vi.fn(),
  }),
}));
vi.mock('../store/editor', () => ({
  useEditor: (pick: (state: object) => unknown) => pick({ tool: 'V', opacity: 0, outline: false }),
}));
vi.mock('../ui/shortcuts', () => ({ allowShortcut: () => true }));
vi.mock('react', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useRef: (value: unknown) => ({
    current: value ?? { getContext: () => ({ clearRect: vi.fn() }) },
  }),
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) dispose.push(cleanup);
  },
}));
afterEach(() => {
  for (const cleanup of dispose.splice(0)) cleanup();
  vi.unstubAllGlobals();
});
function viewer() {
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('ResizeObserver', function () {
    return { observe: vi.fn(), disconnect: vi.fn() };
  });
  const frame: Frame = {
    id: 'a',
    fileName: 'a.png',
    width: 10,
    height: 10,
    status: 'done',
    annotations: [],
  };
  const project: Project = {
    mode: 'instance',
    name: 'А',
    frames: [frame],
    classTemplate: { classes: [] },
  };
  gesture.current = true;
  const element = Viewer({
    frame,
    project,
    file: new File([], 'a.png'),
    cross: false,
    hand: false,
    gamma: 1,
    filter: '',
    stretch: { mode: 'auto', level: 0, window: 1 },
    onSize: vi.fn(),
  });
  return element.props.children[0].props;
}
test('Нулевая заливка скрывает старый слой в режиме экземпляров', () => {
  expect(viewer().children[1].props.style.opacity).toBe(0);
});
test('Потеря захвата отменяет незавершённый мазок', () => {
  viewer().onLostPointerCapture();
  expect(gesture.current).toBe(false);
});
test('Потеря фокуса отменяет незавершённый мазок', () => {
  viewer();
  window.dispatchEvent(new Event('blur'));
  expect(gesture.current).toBe(false);
});
