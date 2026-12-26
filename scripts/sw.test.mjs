import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, expect, test, vi } from 'vitest';

const scope = 'https://example.test/annotator/';
const prefix = 'segmentation:' + scope + ':';
const files = ['index.html', 'assets/image.js', 'opencv.js', 'segmentation-worker.js'];
const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
const handlers = new Map();
const addAll = vi.fn();
const match = vi.fn();
const fetch = vi.fn();
const claim = vi.fn();
const caches = {
  open: vi.fn(async () => ({ addAll, match })),
  keys: async () => [
    prefix + 'old',
    prefix + 'current',
    'segmentation:https://example.test/other/:old',
    'other',
  ],
  delete: vi.fn(async () => true),
};
beforeEach(() => {
  vi.clearAllMocks();
  handlers.clear();
  const self = {
    registration: { scope },
    clients: { claim },
    addEventListener: (name, handler) => handlers.set(name, handler),
  };
  runInNewContext(source, { self, version: 'current', files, URL, Request, caches, fetch });
});

test('Установка кеширует ресурсы по подпути Pages, включая локальный OpenCV', async () => {
  const waitUntil = vi.fn();
  handlers.get('install')({ waitUntil });
  await waitUntil.mock.calls[0][0];
  expect(caches.open).toHaveBeenCalledWith(prefix + 'current');
  const requests = addAll.mock.calls[0][0];
  expect(requests.map((request) => request.url)).toEqual(files.map((file) => scope + file));
  expect(requests.every((request) => request.cache === 'reload')).toBe(true);
});

test('При неудачной загрузке установка отклоняется и прежний кеш остаётся', async () => {
  addAll.mockRejectedValueOnce(Error('Нет сети'));
  const waitUntil = vi.fn();
  handlers.get('install')({ waitUntil });
  await expect(waitUntil.mock.calls[0][0]).rejects.toThrow('Нет сети');
  expect(caches.delete).not.toHaveBeenCalled();
  expect(claim).not.toHaveBeenCalled();
});

test('Активация удаляет только устаревшие версии этого приложения', async () => {
  const waitUntil = vi.fn();
  handlers.get('activate')({ waitUntil });
  await waitUntil.mock.calls[0][0];
  expect(caches.delete).toHaveBeenCalledExactlyOnceWith(prefix + 'old');
  expect(claim).toHaveBeenCalledOnce();
});

test.each([
  ['?start=1', 'index.html'],
  ['opencv.js?v=1', 'opencv.js'],
])('Офлайн-запрос %s обслуживается без сети', async (path, asset) => {
  const response = new Response('Готово');
  match.mockResolvedValueOnce(response);
  const respondWith = vi.fn();
  handlers.get('fetch')({ request: new Request(scope + path), respondWith });
  expect(await respondWith.mock.calls[0][0]).toBe(response);
  expect(match).toHaveBeenCalledWith(scope + asset);
  expect(fetch).not.toHaveBeenCalled();
});

test('Отсутствующий в кеше ресурс загружается по исходному URL', async () => {
  const request = new Request(scope + 'assets/image.js?v=1');
  const respondWith = vi.fn();
  const response = new Response('Файл');
  fetch.mockResolvedValueOnce(response);
  handlers.get('fetch')({ request, respondWith });
  expect(await respondWith.mock.calls[0][0]).toBe(response);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(request);
});

test('Проекты, другие сайты и запросы записи не перехватываются', () => {
  const respondWith = vi.fn();
  for (const request of [
    new Request(scope + '.segmentation-project.json'),
    new Request('https://other.test/annotator/opencv.js'),
    new Request(scope + 'index.html', { method: 'POST' }),
  ])
    handlers.get('fetch')({ request, respondWith });
  expect(respondWith).not.toHaveBeenCalled();
  expect(caches.open).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
