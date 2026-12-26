import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

test.each(['ru', 'en', null, 'invalid'])('Язык при открытии с настройкой %s', async (saved) => {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'segmentation:language' ? saved : null),
  });
  const { t } = await import('./language');
  expect(t('Открыть папку')).toBe(saved === 'en' ? 'Open folder' : 'Открыть папку');
});

test('Запрет хранилища не блокирует смену языка', async () => {
  function blocked() {
    throw new Error('Storage disabled');
  }
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { t, setLanguage } = await import('./language');
  expect(t('Кисть')).toBe('Кисть');
  setLanguage('en');
  expect(t('Кисть')).toBe('Brush');
  expect(t('Загрузка OpenCV.js…')).toBe('Loading OpenCV.js…');
  expect(warning).toHaveBeenCalledOnce();
});
