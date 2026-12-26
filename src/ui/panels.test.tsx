import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { annotation } from '../core/codecs/common';
import type { ClassTemplate, Frame } from '../core/model/types';
import { Slider } from './Slider';

const template: ClassTemplate = {
  locked: true,
  classes: [{ id: 1, name: 'Клетка <А>', color: '#112233', hotkey: '1', attributes: [] }],
};
const frame: Frame = {
  id: '1',
  fileName: 'кадр.png',
  width: 4,
  height: 3,
  status: 'done',
  annotations: [
    {
      ...annotation('a', 1, 0),
      locked: true,
      mask: { x: 1, y: 0, width: 1, height: 1, data: Uint8Array.of(1) },
    },
  ],
};
beforeAll(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
});
afterAll(() => {
  vi.unstubAllGlobals();
});

test('Заблокированный шаблон доступен для экспорта, изменение и импорт отключены', async () => {
  const { Classes } = await import('./Classes');
  const html = renderToStaticMarkup(<Classes template={template} />);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>\+ Класс/);
  expect(html).toMatch(/<input[^>]*type="file"[^>]*disabled/);
  expect(html).toContain('Разблокировать классы');
  expect(html).toContain('<button>Экспорт JSON</button>');
  expect(html).toContain('Клетка &lt;А&gt;');
});

test('Заблокированный объект нельзя перетащить, доступны кнопки видимости и блокировки', async () => {
  const { Objects } = await import('./Objects');
  const html = renderToStaticMarkup(<Objects frame={frame} template={template} />);
  expect(html).toContain('draggable="false"');
  expect(html).toContain('Видимость (T)');
  expect(html).toContain('Блокировка (L)');
  expect(html).toContain('Объекты · 1');
});

test('Ползунок показывает десятичную запятую, доступные подписи и точный шаг', () => {
  const html = renderToStaticMarkup(
    <Slider label="Гамма" min={0.1} max={4} step={0.01} value={1.25} onChange={vi.fn()} />,
  );
  expect(html).toContain('aria-label="Гамма — точное значение"');
  expect(html).toContain('value="1,25"');
  expect(html).toContain('aria-label="Гамма"');
  expect(html).toContain('step="0.01"');
});

test('Под значками инструментов показаны только назначенные горячие клавиши', async () => {
  const { ToolIcon } = await import('./ToolIcon');
  const { tools } = await import('../store/editor');
  for (const tool of [...Object.keys(tools), 'cross'] as (keyof typeof tools | 'cross')[]) {
    const html = renderToStaticMarkup(<ToolIcon tool={tool} />);
    expect(html).toContain('<path d=');
    if (tool === 'cut' || tool === 'cross') expect(html).not.toContain('<kbd');
    else expect(html).toContain('</svg><kbd aria-hidden="true">' + tool + '</kbd>');
  }
});

test('Смена языка переводит панели и сохраняет русские названия классов', async () => {
  const { Classes } = await import('./Classes');
  const { Objects } = await import('./Objects');
  const { setLanguage, diagnostic } = await import('../language');
  const storage = { setItem: vi.fn() };
  vi.stubGlobal('localStorage', storage);
  try {
    setLanguage('en');
    expect(storage.setItem).toHaveBeenCalledWith('segmentation:language', 'en');
    const html = renderToStaticMarkup(
      <Classes template={{ ...template, classes: [{ ...template.classes[0]!, name: 'Кисть' }] }} />,
    );
    expect(html).toContain('Unlock classes');
    expect(html).toContain('Кисть');
    expect(renderToStaticMarkup(<Objects frame={frame} template={template} />)).toContain(
      'Visibility (T)',
    );
    expect(diagnostic('Нет изображения Кисть.png')).toBe('No image Кисть.png');
    expect(
      renderToStaticMarkup(
        <Slider label="Gamma" min={0.1} max={4} step={0.01} value={1.25} onChange={vi.fn()} />,
      ),
    ).toContain('value="1.25"');
  } finally {
    setLanguage('ru');
  }
  expect(renderToStaticMarkup(<Classes template={template} />)).toContain('Разблокировать классы');
});

test('Справка объясняет режим чтения и даёт советы на обоих языках', async () => {
  const { Help } = await import('./Help');
  const { setLanguage } = await import('../language');
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  Object.assign(document, { baseURI: 'https://example.org/' });
  try {
    for (const locale of ['ru', 'en'] as const) {
      setLanguage(locale);
      const html = renderToStaticMarkup(<Help languageButton={null} />);
      expect(html).toContain(locale === 'ru' ? '>GitHub проекта</a>' : '>Project GitHub</a>');
      expect(html).toContain(locale === 'ru' ? 'Советы по разметке' : 'Annotation tips');
      expect(html).toContain(
        locale === 'ru' ? 'без разрешения на запись' : 'without requesting write access',
      );
      expect(html).toContain(
        locale === 'ru' ? 'в этом браузере (IndexedDB)' : 'this browser (IndexedDB)',
      );
    }
  } finally {
    setLanguage('ru');
  }
});

test('Ссылка на GitHub открывается в новой вкладке рядом с почтой', async () => {
  const { Contact } = await import('./Help');
  const html = renderToStaticMarkup(<Contact />);
  expect(html).toContain('mailto:3145tttt@gmail.com');
  expect(html).toContain(
    '<a href="https://github.com/3145tttt/image-annot-tool/tree/main" target="_blank" rel="noopener noreferrer">GitHub проекта</a>',
  );
});
