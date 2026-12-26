import { afterEach, expect, test, vi } from 'vitest';
import { FloodFillProvider } from './providers';

afterEach(() => {
  vi.unstubAllGlobals();
});
test('Ошибка отправки освобождает обработчики и позволяет повторить запрос', async () => {
  const worker = {
    terminate: vi.fn(),
    onmessage: null as ((event: { data: object }) => void) | null,
    postMessage: vi.fn(),
  };
  vi.stubGlobal('document', { baseURI: 'https://example.org/app/' });
  vi.stubGlobal(
    'Worker',
    vi.fn(function () {
      return worker;
    }),
  );
  worker.postMessage
    .mockImplementationOnce(() => worker.onmessage?.({ data: { ready: true } }))
    .mockImplementationOnce(() => {
      throw new Error('clone');
    })
    .mockImplementationOnce(() => worker.onmessage?.({ data: { mask: { width: 1 } } }));
  const provider = FloodFillProvider();
  await provider.init();
  await provider.setImage({ width: 1, height: 1, readRgba: async () => new Uint8Array(4) });
  const run = () =>
    provider.predict([{ kind: 'seed', x: 0, y: 0, tolerance: 1, contiguous: true }]);
  await expect(run()).rejects.toThrow();
  expect(worker.onmessage).toBeNull();
  await expect(run()).resolves.toMatchObject({ width: 1 });
  await provider.dispose();
  expect(worker.terminate).toHaveBeenCalledOnce();
});
