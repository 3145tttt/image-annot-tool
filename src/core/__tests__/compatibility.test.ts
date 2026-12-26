import { expect, test } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { importFiles } from '../codecs/archive';
import { importCoco, exportCoco } from '../codecs/coco';
import { annotation, category } from '../codecs/common';
import { mergeImport, suggestMapping } from '../codecs/mapping';
import { encodePng } from '../codecs/png';
import { decodeRle } from '../codecs/rle';
import { record, travel, type History } from '../history/changes';
import { pixel } from '../mask/binary';
import type { Frame, Project } from '../model/types';

// Эталонные файлы созданы в Pillow независимо от кодека редактора.
const idPng =
  '89504e470d0a1a0a0000000d4948445200000003000000021000000000e88fe5850000001649444154789c63606060d46560646060646060d405000217005f41f590720000000049454e44ae426082';
const palettePng =
  '89504e470d0a1a0a0000000d494844520000000400000002020300000002c695f00000000c504c54450000000b1621ff0102000000170fe9380000000c49444154789c63906098040000de00ab1afc37770000000049454e44ae426082';
function bytes(hex: string) {
  return Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
}
function labels(frame: Frame) {
  const values = new Array<number>(frame.width * frame.height).fill(0);
  for (const item of frame.annotations) {
    for (let i = 0; i < values.length; i++) {
      if (pixel(item.mask!, i % frame.width, Math.floor(i / frame.width))) {
        expect(values[i]).toBe(0);
        values[i] = item.classId;
      }
    }
  }
  return values;
}

test('Внешний PNG 16 бит сохраняет ID выше 255 и порядок строк', () => {
  const { project, format } = importFiles({ 'a.png': bytes(idPng) });
  expect(format).toBe('id');
  expect(labels(project.frames[0]!)).toEqual([0, 301, 1, 1, 0, 301]);
});

test('Индексный PNG 2 бита сопоставляется по RGB из labelmap, а не по индексу палитры', () => {
  const zip = zipSync({
    'набор/masks/a.png': bytes(palettePng),
    'набор/labelmap.txt': strToU8('Фон:0,0,0::\nЯдро:255,1,2::\nКлетка:11,22,33::'),
    'набор/layout.json': strToU8(
      '[{"path":"masks/a.png","fileName":"срез.jpg","width":4,"height":2}]',
    ),
  });
  const { project, format } = importFiles({ 'набор.zip': zip });
  expect(format).toBe('rgb');
  expect(project.frames[0]!.fileName).toBe('срез.jpg');
  expect(labels(project.frames[0]!)).toEqual([0, 2, 1, 0, 1, 2, 0, 1]);
});

const frame: Frame = {
  id: 'a.jpg',
  fileName: 'a.jpg',
  width: 4,
  height: 3,
  status: 'done',
  annotations: [],
};
test('COCO со знаковой дельтой RLE читается по столбцам без полей редактора', () => {
  const project = importCoco({
    images: [{ id: 12, file_name: frame.fileName, width: 4, height: 3 }],
    categories: [{ id: 4, name: 'Ядро' }],
    annotations: [
      {
        id: 17,
        image_id: 12,
        category_id: 4,
        iscrowd: 1,
        area: 3,
        bbox: [0, 0, 3, 3],
        attributes: { occluded: true },
        segmentation: { size: [3, 4], counts: '123O2' },
      },
    ],
  });
  expect(labels(project.frames[0]!)).toEqual([0, 0, 4, 0, 4, 0, 0, 0, 4, 0, 0, 0]);
  expect(exportCoco(project, 'auto', false).annotations[0]).toMatchObject({
    iscrowd: 1,
    occluded: true,
    area: 3,
    bbox: [0, 0, 3, 3],
    segmentation: { size: [3, 4], counts: [1, 2, 3, 1, 5] },
  });
});

test.each([
  { size: [3, 4], counts: [0, 13] },
  { size: [3, 4], counts: [11] },
  { size: [3, 4], counts: [0, -1, 13] },
  { size: [3, 4], counts: '!' },
  { size: [0, 4], counts: [0] },
] as const)('Некорректный RLE отклоняется — %j', ({ size, counts }) => {
  expect(() =>
    decodeRle({ size: [...size], counts: typeof counts === 'string' ? counts : [...counts] }),
  ).toThrow(/RLE|размеры/);
});

test('PNG отклоняет неоднозначную палитру и ID, выходящие за 16 бит', () => {
  const first = category(1, 'Ядро');
  expect(() => encodePng(frame, [first, { ...first, id: 2 }], true)).toThrow(/уникальные цвета/);
  expect(() => encodePng(frame, [{ ...first, color: '#000000' }], true)).toThrow(/чёрного фона/);
  expect(() => encodePng(frame, [{ ...first, id: 65536 }], false)).toThrow(/65535/);
});

test.each([
  ['0 0 0 1 0 0 1.01', /диапазона/],
  ['0 0 0 1 0 NaN 1', /диапазона/],
  ['0 0 0 1 0', /три пары/],
  ['1 0 0 1 0 0 1', /номер класса/],
] as const)('YOLO отклоняет ошибочную строку %s', (line, reason) => {
  expect(() =>
    importFiles({ 'a.txt': strToU8(line), 'data.yaml': strToU8('names: [Ядро]') }),
  ).toThrow(reason);
});

test('Смешанные PNG не объединяются в одну разметку', () => {
  expect(() => importFiles({ 'a.png': bytes(idPng), 'b.png': bytes(palettePng) })).toThrow(
    /одного типа/,
  );
});

function targetProject(): Project {
  return {
    name: 'Набор',
    mode: 'instance',
    classTemplate: { classes: [{ ...category(1, 'Старый'), hotkey: '1' }] },
    frames: [
      {
        ...frame,
        annotations: [
          {
            ...annotation('1', 1, 0),
            mask: { x: 1, y: 0, width: 1, height: 1, data: Uint8Array.of(1) },
          },
        ],
      },
      { ...frame, id: 'b.jpg', fileName: 'b.jpg' },
      { ...frame, id: 'c.jpg', fileName: 'c.jpg' },
    ],
  };
}
const incoming = importFiles({
  'b.txt': strToU8('0 0 0 1 1 0 1'),
  'a.txt': strToU8('1 0 0 1 0 1 1'),
  'classes.json': strToU8(
    JSON.stringify({ classes: [{ ...category(1, 'Клетка'), hotkey: '1' }, category(2, 'Ядро')] }),
  ),
});

test('Пакетный импорт разрешает конфликты ID и горячих клавиш, целиком отменяется и повторяется', () => {
  const target = targetProject();
  const mapping = suggestMapping(incoming, target);
  expect(mapping).toEqual({ frames: [1, 0], classes: [-1, -1] });
  const original = targetProject();
  const merged = mergeImport(incoming, target, mapping, true);
  expect(merged.classTemplate.classes.map((c) => [c.id, c.hotkey])).toEqual([
    [1, '1'],
    [3, undefined],
    [2, undefined],
  ]);
  expect(merged.frames[0]!.annotations.map((item) => [item.id, item.classId, item.zOrder])).toEqual(
    [
      ['1', 1, 0],
      ['1-1', 2, 1],
    ],
  );
  expect(merged.frames[1]!.annotations[0]).toMatchObject({
    classId: 3,
    polygons: [
      {
        outer: [
          { x: 0, y: 0 },
          { x: 4, y: 3 },
          { x: 0, y: 3 },
        ],
      },
    ],
  });
  expect(merged.frames.map((f) => f.status)).toEqual(['inProgress', 'inProgress', 'done']);
  expect(merged.frames[2]).toEqual(original.frames[2]);
  expect(target).toEqual(original);
  const history: History = { past: [], future: [] };
  record(history, target, merged, 2, undefined, true);
  expect(history.past).toHaveLength(1);
  const undone = travel(history, merged, false)!;
  expect(undone).toEqual({ project: original, index: 2 });
  expect(travel(history, undone.project, true)?.project).toEqual(merged);
});

test('При замене пропущенные кадры сохраняются, конфликт назначения не изменяет проект', () => {
  const target = targetProject();
  const original = targetProject();
  const updated = mergeImport(incoming, target, { frames: [-1, 0], classes: [0, 1] }, false);
  expect(updated.frames[0]!.annotations).toHaveLength(1);
  expect(updated.frames[0]!.annotations[0]?.polygons).toBeDefined();
  expect(updated.frames.slice(1)).toEqual(original.frames.slice(1));
  expect(() => mergeImport(incoming, target, { frames: [0, 0], classes: [1, 1] }, false)).toThrow(
    /разные файлы/,
  );
  expect(() => mergeImport(incoming, target, { frames: [-1, -1], classes: [1, 1] }, false)).toThrow(
    /хотя бы один кадр/,
  );
  expect(target).toEqual(original);
});
test('Неоднозначный класс требует выбора', () => {
  const target: Project = {
    name: 'а',
    frames: [frame],
    mode: 'instance',
    classTemplate: { classes: [category(1, 'А'), category(2, 'А')] },
  };
  expect(
    suggestMapping(
      {
        format: 'coco',
        images: {},
        project: { ...target, classTemplate: { classes: [category(3, 'А')] } },
      },
      target,
    ).classes,
  ).toEqual([-2]);
});
test('Повтор пути layout отклоняется', () => {
  expect(() =>
    importFiles({
      'layout.json': strToU8('[{"path":"a.png"},{"path":"a.png"}]'),
      'a.png': bytes(idPng),
    }),
  ).toThrow();
});
test('Повреждение контрольной суммы ZIP блокирует импорт', () => {
  const zip = zipSync({ 'a.png': bytes(idPng) });
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const directory = view.getUint32(zip.length - 6, true);
  zip[directory + 16] = zip[directory + 16]! ^ 1;
  expect(() => importFiles({ 'a.zip': zip })).toThrow();
});
