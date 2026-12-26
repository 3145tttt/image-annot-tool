import { afterEach, expect, test, vi } from 'vitest';

const cleanup: Array<() => void> = [];
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useRef: (current: unknown) => ({ current }),
  useState: () => [undefined, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => {
    const dispose = effect();
    if (dispose) cleanup.push(dispose);
  },
}));
vi.mock('../store/segmentation', () => ({ releaseGrab: vi.fn() }));

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.unstubAllGlobals();
});

test.each([false, true])(
  'Размеры после декодирования при открытии папки, смена сессии=%s',
  async (changed) => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', new EventTarget());
    const worker = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: vi.fn() };
    vi.stubGlobal(
      'Worker',
      vi.fn(function () {
        return worker;
      }),
    );
    const { useSession } = await import('../store/session');
    const { useImage } = await import('./useImage');
    useSession.setState({ session: 1, index: 0, busy: false });
    const notify = vi.fn();
    useImage(
      new File([], 'a.png'),
      undefined,
      'V',
      1,
      { mode: 'auto', level: 0, window: 1 },
      notify,
    );
    useSession.setState({ busy: true });
    worker.onmessage({
      data: { kind: 'image', bitmap: { width: 80, height: 60, close: vi.fn() }, depth: 8 },
    });
    expect(notify).not.toHaveBeenCalled();
    useSession.setState({ session: changed ? 2 : 1, busy: false });
    if (changed) expect(notify).not.toHaveBeenCalled();
    else expect(notify).toHaveBeenCalledExactlyOnceWith(80, 60, 8);
  },
);
