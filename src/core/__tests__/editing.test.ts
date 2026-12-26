import { expect, test } from 'vitest';
import type { Annotation, Project, Point, Polygon } from '../model/types';
import {
  subtractMasks,
  unionMasks,
  blank,
  stroke,
  clean,
  combine,
  crop,
  pixel,
} from '../mask/binary';
import { raster, vector, simplify, contains, intersects, area } from '../geometry/contours';
import { editRing, locate, translate, insertHole } from '../geometry/edit';
import { record, travel, type History } from '../history/changes';
import { pack, unpack, checkFrame, maskBudget } from '../codecs/annotations';

function square(x: number, y: number, d: number) {
  return [
    { x, y },
    { x: x + d, y },
    { x: x + d, y: y + d },
    { x, y: y + d },
  ];
}
const donut: Polygon = { outer: square(10, 20, 10), holes: [square(12, 22, 6)] };
const metadata = {
  id: 'a',
  classId: 1,
  zOrder: 0,
  attributes: {},
  visible: true,
  locked: false,
  occluded: false,
  crowd: false,
};
const item = { ...metadata, polygons: [donut] };
function project(...annotations: Annotation[]): Project {
  return {
    name: 'Тест',
    mode: 'instance',
    classTemplate: { classes: [{ id: 1, name: 'Класс', attributes: [], color: '#123456' }] },
    frames: [
      { id: 'a', width: 4096, height: 4096, fileName: 'a', status: 'inProgress', annotations },
    ],
  };
}
function dot(x: number, y: number) {
  return stroke([{ x, y }], 1, 'circle', 4096, 4096);
}
function sum(data: Uint8Array) {
  let n = 0;
  for (const value of data) n += value;
  return n;
}
test('Кисть хранит только область мазка, соблюдает границы и не оставляет разрывов', () => {
  const m = stroke(
    [
      { x: 3000, y: 3000 },
      { x: 3010, y: 3005 },
    ],
    1,
    'circle',
    4096,
    4096,
  );
  expect(m.data.length).toBe(66);
  expect(sum(m.data)).toBe(11);
  expect([...new Set(m.data)].sort()).toEqual([0, 1]);
  expect(stroke([{ x: 0, y: 0 }], 4, 'square', 4096, 4096).data.length).toBe(4);
  expect(sum(stroke([{ x: 5, y: 5 }], 5, 'circle', 10, 10).data)).toBe(21);
  expect(pixel(m, 2999, 3001)).toBe(0);
});
test('Объединение и ластик обрезают пустые края, не изменяя исходник', () => {
  const a = dot(1, 1),
    b = dot(3, 3),
    both = combine(a, b, 'union');
  expect(both.width).toBe(3);
  expect(combine(both, a, 'subtract')).toEqual(b);
  expect(combine(a, a, 'subtract')).toEqual(blank());
  expect(a.data[0]).toBe(1);
});
test('Малые компоненты удаляются, внешний фон не заполняется', () => {
  const m = combine(raster([donut]), dot(25, 26), 'union');
  expect(clean(m, 1, false)).toEqual(raster([donut]));
  expect(sum(clean(m, 100, true).data)).toBe(101);
  expect(sum(clean(m, 35, true).data)).toBe(65);
});
test('Площадь и дырки сохраняются, включая остров внутри дырки', () => {
  const mask = raster([donut, { outer: square(14, 24, 2), holes: [] }]);
  const polygons = vector(mask);
  expect(sum(mask.data)).toBe(68);
  expect(polygons).toHaveLength(2);
  expect(polygons[1]?.holes).toHaveLength(1);
  expect(raster(polygons)).toEqual(mask);
  expect(contains(item, { x: 14, y: 24 })).toBe(false);
  expect(contains(item, { x: 10, y: 20 })).toBe(true);
});
test('Все конфигурации 3×3 проходят точное двойное преобразование', () => {
  for (let bits = 0; bits < 512; bits++) {
    const m = blank(3, 6, 3, 3);
    for (let i = 0; i < 9; i++) m.data[i] = (bits >> i) & 1;
    expect(raster(vector(m)), String(bits)).toEqual(crop(m));
  }
});
test('Упрощение удаляет промежуточную точку и сохраняет малое кольцо', () => {
  const ring = square(0, 0, 10);
  expect(simplify([ring[0]!, { x: 5, y: 0.1 }, ...ring.slice(1)], 0.2)).toEqual(ring);
  expect(vector(raster([donut]), 100)[0]!.holes.length).toBe(1);
});
test('Добавление и удаление вершины дырки, перенос в границах кадра', () => {
  const p: Point = { x: 15, y: 22 };
  const edge = locate([donut], p, 0.5)!;
  expect(edge.hole).toBe(0);
  const next = editRing([donut], edge, p);
  expect(next[0]!.holes[0]).toHaveLength(5);
  expect(editRing(next, locate(next, p, 0.5)!)).toEqual([donut]);
  expect(translate([donut], -100, -100, 100, 100)[0]?.holes[0]?.[0]).toEqual({ x: 2, y: 2 });
});
test('Маски проекта восстанавливаются без потерь, повреждённые отклоняются', () => {
  const mask = raster([donut]);
  expect(unpack(pack(mask.data), 100)).toEqual(mask.data);
  expect(() => unpack(pack(mask.data), 10)).toThrow();
  const saved = project({ ...metadata, mask });
  expect(checkFrame(saved.frames[0]!, saved.classTemplate)[0]?.mask).toEqual(mask);
  mask.x = -1;
  expect(() => checkFrame(saved.frames[0]!, saved.classTemplate)).toThrow();
});
test('История хранит один изменённый пиксель и обратимо меняет bbox', () => {
  const h: History = { past: [], future: [] };
  const mask = raster([donut]);
  const before = project({ ...metadata, mask });
  const after = project({ ...metadata, mask: combine(mask, dot(21, 27), 'union') });
  record(h, before, after, 0);
  expect(h.past[0]?.edits[0]?.xor?.data.length).toBe(1);
  expect(h.past[0]?.edits[0]?.before).not.toHaveProperty('mask');
  const restored = travel(h, after, false)!.project;
  expect(restored).toEqual(before);
  expect(travel(h, restored, true)?.project).toEqual(after);
});
test('История: вставка вершины, смена представления, флаги, удаление и повтор', () => {
  const h: History = { past: [], future: [] };
  const polygons = editRing([donut], locate([donut], { x: 15, y: 20 }, 0.1)!, { x: 15, y: 19 });
  const mask = raster(polygons);
  const sequence = [
    project(),
    project(item),
    project({ ...item, polygons }),
    project({ ...metadata, mask }),
    project({ ...metadata, mask, locked: true }),
    project(),
  ];
  for (let i = 1; i < sequence.length; i++) record(h, sequence[i - 1]!, sequence[i]!, 0);
  expect(h.past[1]?.edits[0]?.vertices?.added).toHaveLength(1);
  let current = sequence.at(-1)!;
  for (const expected of sequence.slice(0, -1).reverse()) {
    current = travel(h, current, false)!.project;
    expect(current).toEqual(expected);
  }
  for (const expected of sequence.slice(1)) {
    current = travel(h, current, true)!.project;
    expect(current).toEqual(expected);
  }
});
test('Лимит 50 команд и сброс повтора при новом действии', () => {
  const h: History = { past: [], future: [] };
  let current = project();
  for (let i = 0; i < 60; i++) {
    const next = project({ ...metadata, mask: dot(i, 12) });
    record(h, current, next, 0);
    current = next;
  }
  expect(h.past).toHaveLength(50);
  const previous = travel(h, current, false)!.project;
  record(h, previous, project(), 0);
  expect(travel(h, previous, true)).toBeUndefined();
});
test('Внутренний вырез сохраняет дробные координаты, пересечение требует вычитания', () => {
  const hole = square(10.2, 20.2, 1.3);
  const result = insertHole([donut], hole);
  expect(result?.[0]?.outer).toBe(donut.outer);
  expect(result?.[0]?.holes[1]).toEqual(hole);
  expect(insertHole([donut], square(11, 21, 3))).toBeUndefined();
});
test('Мазок на 4К сохраняет только изменённую область и отменяется без потери соседних пикселей', () => {
  const h: History = { past: [], future: [] };
  const mask = blank(0, 0, 4096, 4096);
  mask.data.fill(1);
  const ink = stroke(
    [
      { x: 2048, y: 2048 },
      { x: 2078, y: 2052 },
    ],
    5,
    'circle',
    4096,
    4096,
  );
  const before = project({ ...metadata, mask });
  const after = project({ ...metadata, mask: combine(mask, ink, 'subtract') });
  record(h, before, after, 0, ink);
  expect(h.past[0]?.edits[0]?.xor?.data.length).toBe(35 * 9);
  const restored = travel(h, after, false)!.project.frames[0]!.annotations[0]!.mask!;
  expect(restored.data.indexOf(0)).toBe(-1);
  expect(restored.width).toBe(4096);
});
test('Объединённое изменение порядка, атрибутов и режима обратимо', () => {
  const a = { ...item, zOrder: 1 },
    b = { ...item, id: 'b', zOrder: 0 };
  const before = project(b, a);
  const after = project(
    { ...a, zOrder: 0, attributes: { Число: 2 }, crowd: true },
    { ...b, zOrder: 1, visible: false },
  );
  after.mode = 'semantic';
  const h: History = { past: [], future: [] };
  record(h, before, after, 0);
  const previous = travel(h, after, false)!.project;
  expect(previous).toEqual(before);
  expect(travel(h, previous, true)?.project).toEqual(after);
});

test('Кисть на границе 8K хранит только видимую часть мазка, включая правый нижний пиксель', () => {
  const corner = stroke([{ x: 8191, y: 8191 }], 5, 'square', 8192, 8192);
  expect(corner).toEqual({
    x: 8189,
    y: 8189,
    width: 3,
    height: 3,
    data: new Uint8Array(9).fill(1),
  });
  expect(raster(vector(corner))).toEqual(corner);
  const updated = combine(
    corner,
    stroke([{ x: 8191, y: 8191 }], 1, 'circle', 8192, 8192),
    'subtract',
  );
  const history: History = { past: [], future: [] };
  const before = project({ ...metadata, mask: corner });
  before.frames[0]!.width = 8192;
  before.frames[0]!.height = 8192;
  const after = {
    ...before,
    frames: [{ ...before.frames[0]!, annotations: [{ ...metadata, mask: updated }] }],
  };
  record(history, before, after, 0);
  expect(history.past[0]!.edits[0]!.xor).toEqual({
    x: 8191,
    y: 8191,
    width: 1,
    height: 1,
    data: Uint8Array.of(1),
  });
  expect(travel(history, after, false)?.project).toEqual(before);
});

test('Булевы операции на смещённых масках совпадают с попиксельным эталоном', () => {
  const first = blank(2, 2, 3, 3);
  first.data.set([1, 0, 1, 1, 1, 0, 0, 1, 1]);
  // Перебираем перекрытие, касание и разрыв во всех направлениях.
  for (let y = 0; y <= 6; y++)
    for (let x = 0; x <= 6; x++) {
      const second = blank(x, y, 2, 2);
      second.data.set([1, 1, 0, 1]);
      const union = combine(first, second, 'union');
      const subtract = combine(first, second, 'subtract');
      const xor = combine(first, second, 'xor');
      for (let row = 0; row < 8; row++)
        for (let column = 0; column < 8; column++) {
          const a = pixel(first, column, row);
          const b = pixel(second, column, row);
          expect([
            pixel(union, column, row),
            pixel(subtract, column, row),
            pixel(xor, column, row),
          ]).toEqual([a | b, a & (1 - b), a ^ b]);
        }
      expect(combine(xor, second, 'xor')).toEqual(first);
    }
  expect(first.data).toEqual(Uint8Array.of(1, 0, 1, 1, 1, 0, 0, 1, 1));
});

test('Общий лимит масок проверяется до выделения памяти', () => {
  const reserve = maskBudget();
  for (let i = 0; i < 8; i++) reserve(8192, 8192);
  expect(() => reserve(1, 1)).toThrow(/512/);
});
test('Восстановление отклоняет повтор слоя и оставляет одну геометрию', () => {
  const saved = project({ ...item, mask: dot(1, 1) });
  const frame = saved.frames[0]!;
  expect(checkFrame(frame, saved.classTemplate)[0]?.polygons).toBeUndefined();
  frame.annotations.push({ ...item, id: 'b' });
  expect(() => checkFrame(frame, saved.classTemplate)).toThrow();
});

test('Очистка большой компоненты сохраняет точную границу порога и входные пиксели', () => {
  const mask = blank(3, 5, 129, 129);
  mask.data.fill(1);
  expect(clean(mask, mask.data.length - 1, false)).toEqual(mask);
  expect(clean(mask, mask.data.length, false)).toEqual(blank());
  expect(clean(mask, 10, false)).toEqual(mask);
  expect(sum(mask.data)).toBe(mask.data.length);
  expect(combine(mask, dot(200, 200), 'subtract')).toBe(mask);
});

test('Перемещение вершины не должно пересекать другое отверстие', () => {
  const polygons = [{ outer: square(0, 0, 20), holes: [square(2, 2, 4), square(8, 2, 4)] }];
  expect(editRing(polygons, { polygon: 0, hole: 0, index: 1, edge: false }, { x: 10, y: 3 })).toBe(
    polygons,
  );
});

test('Объединение нескольких масок с пустой частью', () => {
  const a = stroke([{ x: 1, y: 1 }], 2, 'square', 20, 20);
  const b = stroke([{ x: 6, y: 5 }], 3, 'circle', 20, 20);
  expect(unionMasks([blank(), a, b, a])).toEqual(combine(a, b, 'union'));
});
test('Вырез пересечения требует общей растеризации', () => {
  expect(
    insertHole([donut, { outer: square(10, 20, 10), holes: [] }], square(10.2, 20.2, 1)),
  ).toBeUndefined();
});
test('Пересечение двух частей после выреза пустое во всех пикселях', () => {
  const parts = [
    { outer: square(0, 0, 6), holes: [] },
    { outer: square(2, 0, 6), holes: [] },
  ];
  const hole = square(3, 2, 2);
  const direct = insertHole(parts, hole);
  const m = direct
    ? raster(direct)
    : raster(vector(combine(raster(parts), raster([{ outer: hole, holes: [] }]), 'subtract')));
  for (let y = 0; y < 6; y++)
    for (let x = 0; x < 8; x++)
      expect(pixel(m, x, y)).toBe(Number(x < 3 || x >= 5 || y < 2 || y >= 4));
});
test('Пересечение рёбер при ненулевой площади не принимается', () => {
  const bad = project({
    ...metadata,
    polygons: [
      {
        outer: [
          { x: 0, y: 0 },
          { x: 5, y: 4 },
          { x: 0, y: 3 },
          { x: 4, y: 0 },
        ],
        holes: [],
      },
    ],
  });
  expect(() => checkFrame(bad.frames[0]!, bad.classTemplate)).toThrow();
});
test('Повтор мазка внутри полной маски не копирует её', () => {
  const mask = blank(0, 0, 100, 100);
  mask.data.fill(1);
  expect(combine(mask, dot(2, 2), 'union')).toBe(mask);
});
test('Возврат ребра по тому же отрезку запрещён', () => {
  const bad = project({
    ...metadata,
    polygons: [
      {
        outer: [
          { x: 0, y: 0 },
          { x: 5, y: 0 },
          { x: 3, y: 0 },
          { x: 3, y: 4 },
          { x: 0, y: 4 },
        ],
        holes: [],
      },
    ],
  });
  expect(() => checkFrame(bad.frames[0]!, bad.classTemplate)).toThrow();
});
test('После упрощения две части объекта сохраняют разделение', () => {
  const parts = [
    { outer: square(0, 0, 5), holes: [square(1, 1, 3)] },
    { outer: square(7, 0, 5), holes: [] },
  ];
  const mask = raster(parts);
  const result = vector(raster(vector(mask, 3)));
  expect(result).toHaveLength(2);
  expect(result.filter((p) => p.holes.length === 1)).toHaveLength(1);
});

test('Лимит сравнений рёбер общий для всех частей кадра', () => {
  const part = { outer: square(0, 0, 4), holes: [] };
  const p = project({ ...metadata, polygons: [part, part] });
  expect(() => checkFrame(p.frames[0]!, p.classTemplate, 6)).toThrow(/сложн/);
});
test('Повтор крупного штриха не копирует маску и не меняет снимок истории', () => {
  const mask = blank(0, 0, 4096, 4096);
  mask.data.fill(1);
  const mark = blank(1, 1, 257, 257);
  mark.data.fill(1);
  expect(combine(mask, mark, 'union') === mask).toBe(true);
  const erased = combine(mask, mark, 'subtract');
  expect(pixel(mask, 1, 1)).toBe(1);
  expect(pixel(erased, 1, 1)).toBe(0);
  expect(combine(erased, mark, 'subtract') === erased).toBe(true);
});

test('Упрощение не создаёт касаний разделённых островов между центрами пикселей', () => {
  const mask = blank(0, 0, 9, 9);
  mask.data.set(
    [
      '001001111',
      '000010100',
      '001011101',
      '000000100',
      '011011010',
      '001110111',
      '100000100',
      '101011110',
      '001010000',
    ]
      .join('')
      .split('')
      .map(Number),
  );
  const original = vector(mask).sort((a, b) => area(a.outer) - area(b.outer));
  const simplified = vector(mask, 2.1);
  expect(simplified).toHaveLength(original.length);
  for (const [i, part] of original.entries())
    for (let j = 0; j < i; j++)
      if (!intersects(part.outer, original[j]!.outer))
        expect(intersects(simplified[i]!.outer, simplified[j]!.outer)).toBe(false);
});

test('Пакетное вычитание обрезает результат один раз и сохраняет исходные маски', () => {
  const base = blank(2, 2, 5, 1);
  base.data.fill(1);
  const cuts = [dot(2, 2), dot(4, 2), dot(6, 2), dot(4, 2)];
  const result = subtractMasks(base, cuts);
  expect(result).toEqual({ x: 3, y: 2, width: 3, height: 1, data: Uint8Array.of(1, 0, 1) });
  expect(base.data).toEqual(Uint8Array.of(1, 1, 1, 1, 1));
  expect(subtractMasks(result, cuts)).toBe(result);
});

test('При изменении атрибута не читаем вершины повторно', () => {
  const before = project(item);
  const after = project({ ...item, attributes: { x: 1 } });
  checkFrame(before.frames[0]!, before.classTemplate);
  expect(() =>
    checkFrame(after.frames[0]!, before.classTemplate, 0, before.frames[0]),
  ).not.toThrow();
});
test('Объединение рисует полигон в существующий буфер', () => {
  const target = blank(0, 0, 50, 50);
  target.data[0] = 1;
  expect(raster([donut], target) === target).toBe(true);
  expect(pixel(target, 0, 0)).toBe(1);
  expect(pixel(target, 10, 20)).toBe(1);
  expect(pixel(target, 14, 24)).toBe(0);
});
test('Одиночный мазок 4096² не копирует весь буфер до сериализации', () => {
  const mask = blank(0, 0, 4096, 4096);
  mask.data.fill(1);
  let copied = 0;
  const slice = mask.data.slice.bind(mask.data);
  mask.data.slice = (...args) => {
    const copy = slice(...args);
    copied += copy.length;
    return copy;
  };
  const next = combine(mask, dot(2, 2), 'subtract');
  expect(pixel(next, 2, 2)).toBe(0);
  expect(pixel(mask, 2, 2)).toBe(1);
  expect(copied).toBeLessThan(mask.data.length);
  expect(structuredClone(next).data[8194]).toBe(0);
});
test('Два локальных мазка сохраняют снимки для отмены и повтора', () => {
  const first = blank(0, 0, 1024, 1024);
  first.data.fill(1);
  const ink = dot(11, 14);
  const erased = combine(first, ink, 'subtract');
  const second = combine(erased, dot(12, 14), 'subtract');
  const before = project({ ...metadata, mask: erased });
  const after = project({ ...metadata, mask: second });
  const history: History = { past: [], future: [] };
  record(history, before, after, 0, dot(12, 14));
  const restored = travel(history, after, false)!.project;
  expect(pixel(restored.frames[0]!.annotations[0]!.mask!, 12, 14)).toBe(1);
  const repeated = travel(history, restored, true)!.project;
  expect(pixel(repeated.frames[0]!.annotations[0]!.mask!, 12, 14)).toBe(0);
  expect(pixel(first, 11, 14)).toBe(1);
  expect(pixel(erased, 12, 14)).toBe(1);
  expect(pixel(second, 11, 14)).toBe(0);
  expect(pixel(combine(second, ink, 'union'), 11, 14)).toBe(1);
});

test('История возвращает выделение до и после создания объекта', () => {
  const history: History = { past: [], future: [] };
  const before = project(),
    after = project(item);
  record(history, before, after, 0, undefined, false, [[], ['a']]);
  expect(travel(history, after, false)?.selection).toEqual([]);
  expect(travel(history, before, true)?.selection).toEqual(['a']);
});

test('Растеризация окна не переносит пиксели за его границами на соседнюю строку', () => {
  const shapes = [
    donut,
    { outer: square(1, 21, 5), holes: [] },
    { outer: square(18, 23, 4), holes: [] },
  ];
  const full = raster(shapes);
  const windowMask = raster(shapes, blank(11, 23, 7, 5));
  for (let y = 23; y < 28; y++)
    for (let x = 11; x < 18; x++) expect(pixel(windowMask, x, y)).toBe(pixel(full, x, y));
});
