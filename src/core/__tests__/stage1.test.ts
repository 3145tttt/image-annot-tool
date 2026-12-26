import { describe, expect, test } from 'vitest';
import { parseTemplate } from '../codecs/template';
import { intensityTable, limits } from '../model/stretch';

describe('Шаблон классов', () => {
  const item = {
    id: 1,
    name: 'Клетка',
    color: '#98abcd',
    hotkey: '1',
    attributes: [
      { type: 'select', name: 'Вид', options: ['А', 'Б'] },
      { type: 'checkbox', name: 'Дефект' },
      { type: 'text', name: 'Описание' },
      { type: 'number', name: 'Размер' },
    ],
  };
  test('сохраняет блокировку и атрибуты при экспорте и импорте', () => {
    const template = { locked: true, classes: [item] };
    expect(parseTemplate(JSON.stringify(template))).toEqual(template);
  });
  test.each([
    [{ ...item, id: 0 }],
    [item, item],
    [item, { ...item, id: 2 }],
    [{ ...item, color: 'blue' }],
    [{ ...item, attributes: [{ type: 'select', name: 'Вид', options: [] }] }],
    [
      {
        ...item,
        attributes: [
          { type: 'text', name: 'А' },
          { type: 'number', name: 'А' },
        ],
      },
    ],
  ])('отклоняет некорректные данные %#', (...classes) => {
    expect(() => parseTemplate(JSON.stringify({ classes }))).toThrow();
  });
});

describe('16-битное отображение', () => {
  test('перцентили исключают выбросы без изменения исходных отсчётов', () => {
    const samples = Uint16Array.from({ length: 101 }, (_, index) => index * 600);
    const copy = samples.slice();
    expect(limits(samples, 1)).toEqual({ range: [0, 60000], auto: [1200, 58800] });
    expect(samples).toEqual(copy);
  });
  test('игнорирует альфа-канал и корректно показывает однородное поле', () => {
    expect(limits(new Uint16Array([500, 0, 500, 65535]), 2).auto).toEqual([0, 65535]);
  });
  test('окно обрезает значения за пределами диапазона и учитывает младшие биты', () => {
    const table = intensityTable(1024, 1028, 1);
    expect([...table.slice(1023, 1030)]).toEqual([0, 0, 64, 128, 191, 255, 255]);
    expect(intensityTable(1024, 1028, 2)[1025]).toBe(128);
  });
});
