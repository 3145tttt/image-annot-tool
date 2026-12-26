import { test, expect, vi } from 'vitest';
import { unzipSync, strFromU8, strToU8 } from 'fflate';
import type { Frame, Point, Project } from '../model/types';
import { annotation, category } from '../codecs/common';
import { parseTemplate } from '../codecs/template';
import { encodeRle, decodeRle, compressCounts, expandCounts } from '../codecs/rle';
import { exportCoco, importCoco } from '../codecs/coco';
import { decodePng, encodePng } from '../codecs/png';
import { exportYolo, importYolo, readNames } from '../codecs/yolo';
import {
  archiveEntries,
  encodeFrames,
  exportArchive,
  importFiles,
  type Options,
} from '../codecs/archive';
import { mergeImport, suggestMapping } from '../codecs/mapping';
import { blank, crop, pixel } from '../mask/binary';
import { asMask, raster } from '../geometry/contours';
import { record, travel, type History } from '../history/changes';

function square(x: number, y: number, n: number): Point[] {
  return [
    { x, y },
    { x: x + n, y },
    { x: x + n, y: y + n },
    { x, y: y + n },
  ];
}
const poly = { outer: square(1, 2, 8), holes: [square(3, 4, 2)] };
const polygons = [poly, { outer: square(12, 5, 2), holes: [] }];
const attrs = {
  ...annotation('7', 9, 0),
  attributes: { Тип: 'А', Размер: 42 },
  occluded: true,
  crowd: true,
};
const frame: Frame = {
  id: 'Кадры/тест.bmp',
  fileName: 'Кадры/тест.bmp',
  width: 17,
  height: 13,
  status: 'done',
  annotations: [{ ...attrs, polygons }],
};
const project: Project = {
  name: 'Тест',
  mode: 'instance',
  frames: [frame],
  classTemplate: {
    locked: true,
    classes: [
      {
        ...category(9, 'Ядро, «А»'),
        hotkey: '2',
        attributes: [
          { type: 'text', name: 'Тип' },
          { type: 'number', name: 'Размер' },
        ],
      },
      category(301, 'Мембрана'),
      category(48, 'Не используется'),
    ],
  },
};
const classes = project.classTemplate.classes;
const defaults: Options = { format: 'coco', coco: 'auto', compressed: true, holes: 'bridge' };
const mask = raster(polygons);

test('RLE: обход по столбцам, нулевая первая серия, отрицательные дельты', () => {
  const m = blank(0, 0, 3, 2);
  m.data.set([1, 0, 1, 1, 1, 0]);
  expect(encodeRle(m, 3, 2, false).counts).toEqual([0, 2, 1, 2, 1]);
  expect(encodeRle(m, 3, 2).counts).toBe('02100');
  expect(compressCounts([0, 30, 1, 3, 1])).toBe('0n01UO0');
  expect(expandCounts('0n01UO0')).toEqual([0, 30, 1, 3, 1]);
  expect(() => expandCounts('P')).toThrow();
  expect(() => decodeRle({ size: [2, 3], counts: [7] })).toThrow();
});
test('Оба вида RLE для всех масок 3×3 со смещением и без', () => {
  for (let value = 0; value < 512; value++) {
    const m = blank(0, 0, 3, 3);
    for (let i = 0; i < 9; i++) m.data[i] = (value >> i) & 1;
    for (const compressed of [false, true]) {
      expect(decodeRle(encodeRle(crop(m), 3, 3, compressed))).toEqual(crop(m));
      const shifted = crop({ ...m, x: 4, y: 3 });
      expect(decodeRle(encodeRle(shifted, 12, 10, compressed))).toEqual(shifted);
    }
  }
});
test.each(['polygons', 'rle', 'auto'] as const)(
  'COCO %s: площадь, геометрия, флаги, категории и атрибуты',
  (mode) => {
    for (const compressed of [false, true]) {
      const data = exportCoco(project, mode, compressed);
      const entry = data.annotations[0]!;
      expect(entry.bbox).toEqual([1, 2, 13, 8]);
      expect(entry.area).toBe(64);
      if (mode !== 'polygons' && !Array.isArray(entry.segmentation))
        expect(typeof entry.segmentation.counts).toBe(compressed ? 'string' : 'object');
      const back = importCoco(JSON.parse(JSON.stringify(data)));
      expect(back.classTemplate.classes).toEqual(classes);
      const item = back.frames[0]!.annotations[0]!;
      expect(item.attributes).toEqual(attrs.attributes);
      expect(item.occluded && item.crowd).toBe(true);
      expect(asMask(item)).toEqual(mask);
      expect(exportCoco(back, mode, compressed)).toEqual(data);
    }
  },
);
test('COCO без расширений принимает категорию 0 и дробные координаты', () => {
  const data = {
    images: [{ id: 7, width: 50, height: 80, file_name: 'a.png' }],
    categories: [{ id: 0, name: 'А' }],
    annotations: [
      {
        image_id: 7,
        id: 10,
        category_id: 0,
        segmentation: [[1.25, 2, 3, 4, 9, 7]],
        area: 1,
        bbox: [1, 2, 8, 5],
        iscrowd: 0,
      },
    ],
  };
  const back = importCoco(data);
  expect(back.frames[0]!.annotations[0]!.classId).toBe(1);
  expect(exportCoco(back, 'auto').annotations[0]!.segmentation).toEqual(
    data.annotations[0]!.segmentation,
  );
});
test.each([true, false])('PNG RGB=%s: точное восстановление, верхний класс и фон', (rgb) => {
  const layered = {
    ...frame,
    annotations: [
      ...frame.annotations,
      { ...annotation('8', 301, 1), mask: raster([{ outer: square(5, 5, 3), holes: [] }]) },
    ],
  };
  const png = encodePng(layered, classes, rgb);
  expect(png[24]).toBe(rgb ? 8 : 16);
  expect(png[25]).toBe(rgb ? 2 : 0);
  const decoded = decodePng(png, frame.fileName, classes.slice());
  const [first, second] = decoded.frame.annotations;
  expect(pixel(first!.mask!, 3, 4)).toBe(0);
  expect(pixel(first!.mask!, 6, 6)).toBe(0);
  expect(pixel(second!.mask!, 6, 6)).toBe(1);
  expect(second!.classId).toBe(301);
  expect(encodePng(decoded.frame, classes, rgb)).toEqual(png);
  png[30] = 0;
  expect(() => decodePng(png, 'x', [])).toThrow();
});
test('YOLO: список классов, перемычки, явное заполнение и отказ', () => {
  expect(readNames('names: ["Клетка #1"] # комментарий')[0]?.name).toBe('Клетка #1');
  expect(readNames("names: ['Кошка', 'Собака']").map((c) => c.name)).toEqual(['Кошка', 'Собака']);
  expect(readNames('names:\n  0: Клетка\n  1: Ядро')).toHaveLength(2);
  expect(() => exportYolo(frame, classes, 'cancel')).toThrow();
  const { text, groups } = exportYolo(frame, classes, 'bridge');
  expect(text.split('\n')).toHaveLength(2);
  expect(asMask(importYolo(text, frame, classes, groups).annotations[0]!)).toEqual(mask);
  const filled = exportYolo(frame, classes, 'fill');
  expect(pixel(asMask(importYolo(filled.text, frame, classes, groups).annotations[0]!), 3, 4)).toBe(
    1,
  );
});
test('Шаблон классов с неиспользуемыми ID, атрибутами и блокировкой', () => {
  expect(parseTemplate(JSON.stringify(project.classTemplate))).toEqual(project.classTemplate);
});
test.each(['id', 'rgb', 'yolo', 'coco'] as const)(
  'Архив %s восстанавливает классы и координаты',
  (format) => {
    const bytes = exportArchive(project, { ...defaults, format });
    const files = unzipSync(bytes);
    expect(strFromU8(files['README.txt']!)).toContain('Импортировать');
    const back = importFiles({ 'проверка.zip': bytes });
    expect(back.format).toBe(format);
    expect(back.project.classTemplate.classes).toEqual(classes);
    expect(asMask(back.project.frames[0]!.annotations[0]!)).toEqual(mask);
    expect(suggestMapping(back, project).frames).toEqual([0]);
  },
);
test('Полный проект с двумя кадрами, бинарной маской и атрибутами', () => {
  const second = {
    ...frame,
    fileName: 'b.png',
    id: 'b.png',
    annotations: [{ ...attrs, visible: false, locked: true, mask }],
  };
  const original = { ...project, frames: [frame, second] };
  const images = {
    [frame.fileName]: Uint8Array.of(4, 5, 6),
    'b.png': encodePng(frame, classes, true),
  };
  const bytes = exportArchive(original, { ...defaults, format: 'project' }, images);
  const back = importFiles({ 'project.zip': bytes });
  expect(back.project).toEqual(original);
  expect(back.images).toEqual(images);
});
test('Импорт отдельных меток YOLO: сопоставление, добавление, замена и одна отмена', () => {
  const incoming = importFiles({
    'data.yaml': strToU8('names: [Ядро]'),
    'тест.txt': strToU8('0 0 0 1 0 1 1'),
    'b.txt': strToU8('0 0 0 1 0 0 1'),
  });
  const target = { ...project, frames: [frame, { ...frame, id: 'b', fileName: 'b.jpg' }] };
  const map = suggestMapping(incoming, target);
  expect(map.frames).toEqual([0, 1]);
  map.classes = [9];
  const added = mergeImport(incoming, target, map, true);
  expect(added.frames[0]?.annotations).toHaveLength(2);
  const next = mergeImport(incoming, target, map, false);
  expect(next.frames[0]!.annotations[0]!.polygons![0]!.outer[2]).toEqual({ x: 17, y: 13 });
  const history: History = { past: [], future: [] };
  record(history, target, next, 1, undefined, true);
  expect(travel(history, next, false)?.project).toEqual(target);
  expect(travel(history, target, true)?.project).toEqual(next);
});
test('Архив с несколькими страницами TIFF различает кадры, пустые метки и совпадающие имена', () => {
  const frames = [0, 1].map((pageIndex) => ({
    ...frame,
    fileName: 'набор/срез.tif',
    pageIndex,
    id: 'срез#' + pageIndex,
    annotations: pageIndex ? [] : frame.annotations,
  }));
  const source = { ...project, frames };
  for (const format of ['yolo', 'coco', 'id', 'rgb'] as const) {
    const imported = importFiles({ 'x.zip': exportArchive(source, { ...defaults, format }) });
    expect(suggestMapping(imported, source).frames).toEqual([0, 1]);
    expect(imported.project.frames[1]!.annotations).toEqual([]);
  }
});
test('Сопоставление по цвету, неизвестные классы, неоднозначное имя и запрет изменения размеров', () => {
  const input = importFiles({ 'тест.png': encodePng(frame, classes, true) });
  const dup = { ...frame, id: 'b', fileName: 'Другие/тест.bmp' };
  const map = suggestMapping(input, { ...project, frames: [frame, dup] });
  expect(map.classes).toEqual([9]);
  expect(map.frames).toEqual([-1]);
  const target = { ...project, frames: [{ ...frame, width: 18 }] };
  expect(() => mergeImport(input, target, { classes: [9], frames: [0] }, false)).toThrow(/Размеры/);
  expect(() => mergeImport(input, project, { classes: [-1], frames: [0] }, true)).toThrow(
    /заблокирован/,
  );
  expect(
    mergeImport(input, project, { classes: [301], frames: [0] }, false).frames[0]!.annotations[0]!
      .classId,
  ).toBe(301);
});
test('Внешняя маска ID без палитры создаёт редактируемый объект. Неизвестный формат отклоняется', () => {
  const incoming = importFiles({ 'тест.png': encodePng(frame, [classes[0]!], false) });
  expect(incoming.project.classTemplate.classes[0]?.id).toBe(9);
  expect(incoming.project.frames[0]?.annotations[0]?.mask).toEqual(mask);
  expect(() => importFiles({ 'invalid.json': strToU8('{}') })).toThrow();
});
test('Исходные имена README и train допустимы в labels, несколько дырок сохраняются', () => {
  const polygon = { outer: square(1, 1, 11), holes: [square(2, 2, 2), square(6, 5, 3)] };
  const obj = { ...attrs, polygons: [polygon] };
  const frames = ['README', 'train'].map((name) => ({
    ...frame,
    id: name,
    fileName: name + '.jpg',
    annotations: [obj],
  }));
  const data = exportArchive({ ...project, frames }, { ...defaults, format: 'yolo' });
  const back = importFiles({ 'x.zip': data });
  expect(back.project.frames).toHaveLength(2);
  expect(asMask(back.project.frames[0]!.annotations[0]!)).toEqual(raster([polygon]));
});

test('Длинный сжатый RLE сохраняет серии на границах блоков', () => {
  const mask = blank(3, 5, 129, 129);
  for (let i = 0; i < mask.data.length; i++) mask.data[i] = 1 - (i % 2);
  const encoded = encodeRle(mask, 140, 140);
  expect(expandCounts(String(encoded.counts))).toEqual(encodeRle(mask, 140, 140, false).counts);
  expect(decodeRle(encoded)).toEqual(mask);
});

test('COCO учитывает общие пиксели двух частей один раз', () => {
  const parts = [1, 3].map((x) => ({ outer: square(x, 1, 4), holes: [] }));
  const data = { ...project, frames: [{ ...frame, annotations: [{ ...attrs, polygons: parts }] }] };
  expect(exportCoco(data, 'polygons').annotations[0]?.area).toBe(24);
});
test('Многострочный список YAML и дубликат индекса', () => {
  expect(readNames('names: [\n  "Ядро",\n  "Фон"\n]')).toHaveLength(2);
  expect(() => readNames('names: {0: A, 0: B}')).toThrow();
});

test('PNG сохраняет границы 8 и 16 бит, отказ по лимиту не меняет классы', () => {
  const labels = [1, 255, 256, 65535].map((id) => category(id, String(id)));
  const annotations = labels.map(({ id }, i) => ({
    ...annotation(String(id), id, i),
    mask: { ...blank(i + 1, 0, 1, 1), data: Uint8Array.of(1) },
  }));
  const encoded = encodePng({ ...frame, width: 5, height: 1, annotations }, labels, false);
  const restored = decodePng(encoded, 'test.png', []);
  expect(restored.frame.annotations.map((a) => [a.classId, a.mask?.x])).toEqual([
    [1, 1],
    [255, 2],
    [256, 3],
    [65535, 4],
  ]);
  const empty: typeof labels = [];
  expect(() =>
    decodePng(encoded, 'test.png', empty, () => {
      throw new Error('Лимит');
    }),
  ).toThrow('Лимит');
  expect(empty).toEqual([]);
});

test('Общий лимит файлов разметки при экспорте', async () => {
  const { zipEntries } = await import('../codecs/archive');
  expect(() => zipEntries({ 'a.txt': new Uint8Array(4), 'b.txt': new Uint8Array(3) }, 6)).toThrow(
    /разметки/,
  );
});
test('Пустая маска отклоняется, поля обрезаются', async () => {
  const { checkFrame } = await import('../codecs/annotations');
  const mask = blank(1, 2, 3, 3);
  const input = { ...frame, annotations: [{ ...attrs, mask }] };
  expect(() => checkFrame(input, project.classTemplate)).toThrow(/пуст/i);
  mask.data[4] = 1;
  expect(checkFrame(input, project.classTemplate)[0]!.mask).toEqual(crop(mask));
});
test('Отдельный TXT с перемычкой восстанавливает отверстие', () => {
  const classes = project.classTemplate.classes;
  const { text } = exportYolo(frame, classes, 'bridge');
  expect(importYolo(text, frame, classes).annotations[0]!.polygons![0]!.holes).toHaveLength(1);
});
test('Перемычка не пересекает выемку внешнего контура', async () => {
  const { bridge } = await import('../codecs/common');
  const outer = [
    [0, 0],
    [4, 0],
    [4, 8],
    [5, 8],
    [5, 4],
    [5, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ].map(([x, y]) => ({ x: x!, y: y! }));
  const ring = bridge({ outer, holes: [square(2, 4, 1)] });
  expect(ring.filter((p) => p.x === 5 && p.y === 4)).toHaveLength(1);
});

test('ZIP с другим локальным именем отклоняется и при чтении из памяти', () => {
  const bytes = exportArchive(project, { ...defaults, format: 'id' });
  bytes[30] = 120;
  expect(() => importFiles({ 'x.zip': bytes })).toThrow(/ZIP/);
});
test('Полный проект разбирается один раз', () => {
  const files = unzipSync(
    exportArchive(
      project,
      { ...defaults, format: 'project' },
      { [frame.fileName]: Uint8Array.of(1) },
    ),
  );
  const text = strFromU8(files['project.json']!);
  const spy = vi.spyOn(JSON, 'parse');
  try {
    expect(importFiles(files).project).toEqual(project);
    expect(spy.mock.calls.filter(([input]) => input === text)).toHaveLength(1);
  } finally {
    spy.mockRestore();
  }
});
test('Сопоставление классов читает названия линейно', () => {
  let reads = 0;
  const labels = Array.from({ length: 100 }, (_, i) => ({
    ...category(i + 1, 'A'),
    get name() {
      reads++;
      return 'A' + i;
    },
  }));
  const target = { ...project, classTemplate: { classes: labels } };
  const incoming = {
    ...project,
    classTemplate: { classes: labels.map((_, i) => category(i + 101, 'A' + i)) },
  };
  expect(suggestMapping({ format: 'coco', project: incoming, images: {} }, target).classes).toEqual(
    labels.map((c) => c.id),
  );
  expect(reads).toBe(labels.length);
});
test('Разбор перемычек не сбрасывает индекс рёбер после каждого отверстия', () => {
  const polygon = { outer: square(1, 1, 11), holes: [square(2, 2, 2), square(6, 5, 3)] };
  const { text } = exportYolo(
    { ...frame, annotations: [{ ...attrs, polygons: [polygon] }] },
    classes,
    'bridge',
  );
  const spy = vi.spyOn(Map.prototype, 'clear');
  try {
    const restored = importYolo(text, frame, classes);
    const resets = spy.mock.calls.length;
    expect(asMask(restored.annotations[0]!)).toEqual(raster([polygon]));
    expect(resets).toBe(0);
  } finally {
    spy.mockRestore();
  }
});

test.each([false, true])('Сгенерированное имя PNG не заменяет ID или цвет, RGB=%s', (rgb) => {
  const input = importFiles({ 'a.png': encodePng(frame, [classes[0]!], rgb) });
  const generated = input.project.classTemplate.classes[0]!;
  const target = {
    ...project,
    classTemplate: { classes: [classes[0]!, category(12, generated.name)] },
  };
  expect(suggestMapping(input, target).classes).toEqual([9]);
  const named = importFiles({
    'a.png': encodePng(frame, [classes[0]!], rgb),
    'classes.json': strToU8(JSON.stringify([{ ...classes[0]!, name: generated.name }])),
  });
  expect(suggestMapping(named, target).classes).toEqual([-2]);
});

test.each([undefined, 0])(
  'Архив не допускает повтор исходника с разными ID, страница %s',
  (pageIndex) => {
    const fileName = pageIndex === undefined ? 'a.png' : 'b.tif';
    const frames = ['a', 'b'].map((id) => ({ ...frame, id, fileName, pageIndex }));
    const files = {
      'project.json': strToU8(JSON.stringify({ ...project, version: 1, frames })),
      ['images/' + fileName]: Uint8Array.of(1),
    };
    expect(() => importFiles(files)).toThrow(/Повторяется/);
    if (pageIndex === 0) {
      frames[1]!.pageIndex = 1;
      files['project.json'] = strToU8(JSON.stringify({ ...project, version: 1, frames }));
      expect(importFiles(files).project.frames).toHaveLength(2);
    }
  },
);

test('Лимит полного ZIP проверяется до запроса следующего кадра с учётом UTF-8 и масок', () => {
  const options = { ...defaults, format: 'project' as const };
  const source = { ...project, frames: [frame, frame] };
  const steps = encodeFrames(source, options, 1000);
  expect(steps.next().value).toBe(0);
  const large = { ...attrs, attributes: { ...attrs.attributes, Текст: 'Я'.repeat(600) }, mask };
  expect(() => steps.next([large])).toThrow(/разметки/i);
});

test('Бюджет ZIP включает каждый байт маски, описания и русского README', () => {
  const options = { ...defaults, format: 'project' as const };
  const source = { ...project, frames: [{ ...frame, annotations: [{ ...attrs, mask }] }] };
  const entries = archiveEntries(source, options);
  let total = 0;
  for (const data of Object.values(entries)) total += data.byteLength;
  expect(archiveEntries(source, options, total)).toEqual(entries);
  expect(() => archiveEntries(source, options, total - 1)).toThrow(/разметки/);
});

test.each(['project', 'coco', 'id', 'rgb', 'yolo'] as const)(
  'Язык архива %s меняет только README',
  (format) => {
    const russian = archiveEntries(project, { ...defaults, format });
    const english = archiveEntries(project, { ...defaults, format, language: 'en' });
    expect(strFromU8(english['README.txt']!)).toContain('Open Import annotations');
    expect(strFromU8(russian['README.txt']!)).toContain('Импортировать разметку');
    delete russian['README.txt'];
    delete english['README.txt'];
    expect(english).toEqual(russian);
  },
);
