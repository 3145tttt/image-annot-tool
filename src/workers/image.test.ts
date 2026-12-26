import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Reply, Request } from './image';

// Pillow, две страницы: серый 16 бит (1024…1029) и серый 8 бит (17, 231).
const stacks = {
  LZW: 'SUkqABgAAACAAACAECAICAMCQkCgSAgACQAAAQMAAQAAAAMAAAABAQMAAQAAAAIAAAACAQMAAQAAABAAAAADAQMAAQAAAAUAAAAGAQMAAQAAAAEAAAARAQQAAQAAAAgAAAAWAQMAAQAAAAIAAAAXAQQAAQAAAA8AAAAcAQMAAQAAAAEAAACeAAAAAAAAAAAASUkqAA4AAACABFzwEAAJAAABAwABAAAAAgAAAAEBAwABAAAAAQAAAAIBAwABAAAACAAAAAMBAwABAAAABQAAAAYBAwABAAAAAQAAABEBBAABAAAAmAAAABYBAwABAAAAAQAAABcBBAABAAAABQAAABwBAwABAAAAAQAAAAAAAAA=',
  Deflate:
    'SUkqABwAAAB4nGNgYWRhYmFmYWFhZQEAAOIAKAkAAAEDAAEAAAADAAAAAQEDAAEAAAACAAAAAgEDAAEAAAAQAAAAAwEDAAEAAAAIAAAABgEDAAEAAAABAAAAEQEEAAEAAAAIAAAAFgEDAAEAAAACAAAAFwEEAAEAAAAUAAAAHAEDAAEAAAABAAAApgAAAAAASUkqABYAAAB4nAECAP3/EecBCwD5AAkAAAEDAAEAAAACAAAAAQEDAAEAAAABAAAAAgEDAAEAAAAIAAAAAwEDAAEAAAAIAAAABgEDAAEAAAABAAAAEQEEAAEAAACYAAAAFgEDAAEAAAABAAAAFwEEAAEAAAANAAAAHAEDAAEAAAABAAAAAAAAAAAAAAAAAAAA',
};

const close = vi.fn();
beforeEach(async () => {
  vi.resetModules();
  close.mockClear();
  vi.stubGlobal('self', {});
  // В Node нет Canvas. Читаем результат декодирования через тот же порт, что и сегментация.
  vi.stubGlobal('ImageData', function (data: Uint8ClampedArray, width: number, height: number) {
    return { data, width, height };
  });
  vi.stubGlobal('createImageBitmap', async (image: ImageData) => ({ ...image, close }));
  await import('./image');
});
afterEach(() => vi.unstubAllGlobals());

function request(data: Exclude<Request, { kind: 'tile' }>) {
  return new Promise<Reply>((resolve) => {
    vi.stubGlobal('postMessage', resolve);
    self.onmessage!(new MessageEvent('message', { data }));
  });
}
async function tile(
  x: number,
  y: number,
  width: number,
  height: number,
  cols = width,
  rows = height,
) {
  const { port1, port2 } = new MessageChannel();
  try {
    return await new Promise<Uint8Array | null>((resolve) => {
      port1.onmessage = (event) => resolve(event.data);
      const data: Request = { kind: 'tile', port: port2, x, y, width, height, cols, rows };
      self.onmessage!(new MessageEvent('message', { data }));
    });
  } finally {
    port1.close();
    port2.close();
  }
}

test.each(Object.entries(stacks))(
  'TIFF %s: страницы, младшие биты и обратимость окна',
  async (_, encoded) => {
    const file = new File(
      [Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))],
      'стек.tiff',
    );
    expect(await request({ kind: 'pages', file })).toEqual({
      kind: 'pages',
      pages: [
        { width: 3, height: 2 },
        { width: 2, height: 1 },
      ],
    });
    expect(await request({ kind: 'open', file, page: 0 })).toMatchObject({
      kind: 'image',
      depth: 16,
    });
    const stretch = { mode: 'manual', window: 4, level: 1026 } as const;
    expect(await request({ kind: 'render', stretch, gamma: 1 })).toMatchObject({ kind: 'image' });
    expect(await tile(1, 0, 2, 2)).toEqual(
      Uint8Array.of(64, 64, 64, 255, 128, 128, 128, 255, 255, 255, 255, 255, 255, 255, 255, 255),
    );
    expect(await tile(0, 0, 3, 2, 2, 1)).toEqual(
      Uint8Array.of(191, 191, 191, 255, 255, 255, 255, 255),
    );
    expect(await tile(1, 0, 3, 2)).toBeNull();
    expect(await tile(0, 0, 3, 2, 4, 1)).toBeNull();
    await request({ kind: 'render', stretch: { ...stretch, mode: 'range' }, gamma: 1 });
    expect(await tile(0, 1, 2, 1)).toEqual(Uint8Array.of(153, 153, 153, 255, 204, 204, 204, 255));
    expect(await request({ kind: 'open', file, page: 1 })).toMatchObject({
      kind: 'image',
      depth: 8,
    });
    expect(await tile(0, 0, 2, 1)).toEqual(Uint8Array.of(17, 17, 17, 255, 231, 231, 231, 255));
    expect(close).toHaveBeenCalledTimes(4);
  },
);

test('До открытия кадра порт возвращает отказ, отсутствующая страница даёт ошибку', async () => {
  expect(await tile(0, 0, 1, 1)).toBeNull();
  const file = new File(
    [Uint8Array.from(atob(stacks.LZW), (char) => char.charCodeAt(0))],
    'стек.tiff',
  );
  expect(await request({ kind: 'open', file, page: 2 })).toMatchObject({
    kind: 'error',
    message: expect.stringMatching(/Страница TIFF/),
  });
  expect(close).not.toHaveBeenCalled();
});

test('Сканирование папки сохраняет относительные пути, сортирует кадры и пропускает испорченный TIFF', async () => {
  const { scan, selected } = await import('../storage/files');
  const terminate = vi.fn();
  vi.stubGlobal('Worker', function () {
    return {
      terminate,
      onmessage: null as ((event: MessageEvent<Reply>) => void) | null,
      async postMessage(data: Extract<Request, { kind: 'pages' }>) {
        const reply = await request(data);
        this.onmessage!(new MessageEvent('message', { data: reply }));
      },
    };
  });
  const stack = Uint8Array.from(atob(stacks.Deflate), (char) => char.charCodeAt(0));
  const images = ['10.png', '2.png', '3.tif', '4.tif', 'описание.txt'].map((name) => {
    const file = new File(name === '3.tif' ? [stack] : [], name);
    Object.defineProperty(file, 'webkitRelativePath', { value: 'Набор/Срезы/' + name });
    return file;
  });
  const source = selected(images);
  expect(source.name).toBe('Набор');
  const { frames, errors } = await scan(source);
  expect(errors).toEqual(['Срезы/4.tif']);
  expect(frames.map((frame) => frame.id)).toEqual([
    'Срезы/2.png',
    'Срезы/3.tif#0',
    'Срезы/3.tif#1',
    'Срезы/10.png',
  ]);
  expect(frames[2]).toMatchObject({ width: 2, height: 1, pageIndex: 1, fileName: 'Срезы/3.tif' });
  expect(terminate).toHaveBeenCalledOnce();
  await expect(scan({ name: 'Пустая', files: new Map() })).rejects.toThrow(/Не найдены/);
  const plain = await scan(selected([images[0]!]));
  expect(plain.frames).toHaveLength(1);
  expect(terminate).toHaveBeenCalledOnce();
});

test('Серый Float32 TIFF сохраняет знак и диапазон при растяжке', async () => {
  const encoded =
    'SUkqAAgAAAAKAAABBAABAAAABAAAAAEBBAABAAAAAQAAAAIBAwABAAAAIAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAAhgAAABYBBAABAAAAAQAAABcBBAABAAAAEAAAABwBAwABAAAAAQAAAFMBAwABAAAAAwAAAAAAAAAAAIC/AAAAAAAAgD8AAABA';
  const file = new File([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))], 'float.tiff');
  expect(await request({ kind: 'open', file, page: 0 })).toMatchObject({
    kind: 'image',
    depth: 32,
  });
  await request({ kind: 'render', stretch: { mode: 'range', window: 1, level: 0 }, gamma: 1 });
  expect(await tile(0, 0, 4, 1)).toEqual(
    Uint8Array.of(0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 255, 255, 255, 255, 255),
  );
});
test('Заголовок PNG проверяется до декодирования', async () => {
  const data = new Uint8Array(32);
  data.set([137, 80, 78, 71, 13, 10, 26, 10]);
  data.fill(255, 16, 24);
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  expect(
    await request({ kind: 'open', file: new File([data], 'a.png'), page: undefined }),
  ).toMatchObject({ kind: 'error' });
  expect(decode).not.toHaveBeenCalled();
});
test('Сканирование и переключение страниц не читают стек полностью', async () => {
  const file = new File(
    [Uint8Array.from(atob(stacks.Deflate), (c) => c.charCodeAt(0))],
    'stack.tif',
  );
  const all = vi.spyOn(file, 'arrayBuffer');
  const listing = await request({ kind: 'pages', file, withOffsets: true });
  if (listing.kind !== 'pages') throw Error('Нет страниц');
  expect(listing.directories).toHaveLength(2);
  for (const page of [1, 0])
    expect(
      (await request({ kind: 'open', file, page, directory: listing.directories![page]! })).kind,
    ).toBe('image');
  expect(all).not.toHaveBeenCalled();
});
