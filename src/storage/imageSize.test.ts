import { test, expect, vi, afterEach } from 'vitest';
import { inspectImage, measureMappedFrames } from './imageSize';
test.each([
  [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 3, 0, 0, 0, 2],
  [66, 77, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 0, 0, 0, 3, 0, 0, 0, 2, 0, 0, 0],
  [255, 216, 255, 192, 0, 8, 8, 0, 2, 0, 3, 1],
  [
    82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 88, 10, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 1,
    0, 0,
  ],
])('Разбор размеров без декодирования, первый байт %i', async (...bytes) => {
  expect(await inspectImage(new File([Uint8Array.from(bytes)], 'a'))).toEqual({
    width: 3,
    height: 2,
  });
});

afterEach(() => vi.unstubAllGlobals());

test.each([true, false])(
  'Измеряются только выбранные кадры, отмена при декодировании=%s',
  async (cancel) => {
    const controller = new AbortController();
    const close = vi.fn();
    const decode = vi.fn(async () => {
      if (cancel) controller.abort();
      return { width: 8, height: 5, close };
    });
    vi.stubGlobal('createImageBitmap', decode);
    const bytes = Uint8Array.of(
      137,
      80,
      78,
      71,
      13,
      10,
      26,
      10,
      0,
      0,
      0,
      13,
      73,
      72,
      68,
      82,
      0,
      0,
      0,
      8,
      0,
      0,
      0,
      5,
    );
    const files = new Map([['b.png', new File([bytes], 'b.png')]]);
    const frames = ['a.png', 'b.png', 'broken.png'].map((fileName, i) => ({
      fileName,
      id: fileName,
      width: i ? 0 : 4,
      height: i ? 0 : 3,
      status: 'unannotated' as const,
      annotations: [],
    }));
    const result = measureMappedFrames(frames, [0, 1, -1], files, controller.signal);
    if (cancel) await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    else
      expect((await result).map((f) => [f.width, f.height])).toEqual([
        [4, 3],
        [8, 5],
        [0, 0],
      ]);
    expect(decode).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(frames[1]!.width).toBe(0);
  },
);
