import { appError } from '../model/errors';
import { crc } from './crc';
import { zipSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import type { Frame, Project, ClassTemplate, AnnotationClass } from '../model/types';
import { maskBudget, pack, unpack, checkFrame } from './annotations';
import { parseTemplate } from './template';
import { exportCoco, importCoco, type CocoMode } from './coco';
import { frameName, stem, category } from './common';
import { encodePng, decodePng } from './png';
import { dimensions } from './rle';
import { yoloYaml, exportYolo, importYolo, readNames, type Holes } from './yolo';

import { safe, maxAnnotationBytes, maxArchiveBytes, zipDirectory } from './zip';
export { safe, maxAnnotationBytes, maxArchiveBytes } from './zip';
export type Files = Record<string, Uint8Array>;
export type Format = 'coco' | 'id' | 'rgb' | 'yolo' | 'project';
export type Options = {
  language?: 'ru' | 'en';
  format: Format;
  coco: CocoMode;
  compressed: boolean;
  holes: Holes;
};
export type Imported = {
  format: Format;
  project: Project;
  normalizedFrames?: string[];
  pngNamedClasses?: number;
  images: Files;
};
type Layout = { path: string; fileName: string; width: number; height: number; groups?: number[] };
const descriptions = {
  coco: 'COCO JSON — файл annotations.json. Координаты в пикселях. Серии RLE записаны по столбцам. Для полигонов с отверстиями используются перемычки и дополнительное поле rings.',
  id: 'Одноканальные PNG в masks. Значение пикселя — ID класса, 0 — фон. Верхний объект перекрывает нижний.',
  rgb: 'Цветные PNG в masks. Чёрный цвет — фон. Соответствие цветов и классов указано в classes.json и labelmap.txt.',
  yolo: 'YOLO Segmentation. Разместите исходные изображения в images с теми же именами, что в labels. В каждой строке индекс класса от нуля и пары координат от 0 до 1. Для обучения настройте разбиение в data.yaml.',
  project:
    'Полный проект. Папка images содержит исходники, masks — упакованные бинарные маски. Состояние редактора записано в project.json. Для восстановления выберите ZIP целиком.',
};
const englishDescriptions = {
  coco: 'COCO JSON in annotations.json. Coordinates are in pixels. RLE runs are column-major. Polygons with holes use bridges and an additional rings field.',
  id: 'Single-channel PNGs in masks. Pixel values are class IDs, 0 is background. Top objects cover lower ones.',
  rgb: 'Color PNGs in masks. Black is background. See classes.json and labelmap.txt for class colors.',
  yolo: 'YOLO Segmentation. Place source images in images with names matching labels. Each line contains a zero-based class index and coordinate pairs from 0 to 1. Configure dataset splits in data.yaml before training.',
  project:
    'Full project. Original files are in images and packed binary masks in masks. Editor state is stored in project.json. Select the entire ZIP to restore.',
};
const russianInstructions =
  '\n\nОткройте «Импортировать разметку» и выберите этот архив. Проверьте соответствие кадров и классов перед применением.\n';
function json(value: unknown) {
  return strToU8(JSON.stringify(value));
}
export function archiveEntries(project: Project, options: Options, limit = maxAnnotationBytes) {
  const steps = encodeFrames(project, options, limit);
  let step = steps.next();
  while (!step.done) step = steps.next(project.frames[step.value]!.annotations);
  return step.value;
}

// Worker запрашивает следующий кадр после упаковки предыдущего.
export function* encodeFrames(
  project: Project,
  options: Options,
  limit = maxAnnotationBytes,
): Generator<number, Files, Frame['annotations']> {
  const files: Files = Object.create(null);
  const { format } = options;
  const english = options.language === 'en';
  let readme = english ? englishDescriptions[format] : descriptions[format];
  const instructionsSuffix = english
    ? '\n\nOpen Import annotations and select this archive. Check frame and class mappings before applying.\n'
    : russianInstructions;
  const classes = project.classTemplate.classes;
  function checked(index: number, annotations: Frame['annotations']) {
    const frame = { ...project.frames[index]!, annotations };
    dimensions(frame.width, frame.height);
    checkFrame(frame, project.classTemplate);
    safe(frame.fileName);
    return frame;
  }
  if (format === 'project') {
    const reserve = maskBudget();
    let count = 0;
    const header = JSON.stringify({ ...project, frames: undefined, version: 1 });
    const chunks: Uint8Array[] = [];
    let length = 0;
    const instructions = strToU8(readme + instructionsSuffix);
    files['README.txt'] = instructions;
    let remaining = limit;
    function consume(bytes: number) {
      remaining -= bytes;
      if (remaining < 0) throw appError('format', 'Превышен лимит размера разметки в архиве.');
    }
    function append(text: string) {
      if (text.length > remaining)
        throw appError('format', 'Превышен лимит размера разметки в архиве.');
      const bytes = strToU8(text);
      consume(bytes.length);
      chunks.push(bytes);
      length += bytes.length;
    }
    consume(instructions.length);
    append(header.slice(0, -1) + ',"frames":[');
    for (let index = 0; index < project.frames.length; index++) {
      const frame = checked(index, yield index);
      if (index) append(',');
      append(
        JSON.stringify(frame, (key, value) => {
          if (key !== 'mask' || !(value?.data instanceof Uint8Array)) return value;
          reserve(value.width, value.height);
          consume(Math.ceil(value.data.length / 8));
          const path = 'masks/' + count + '.bin';
          count++;
          files[path] = pack(value.data);
          return { x: value.x, y: value.y, width: value.width, height: value.height, path };
        }),
      );
    }
    append(']}');
    const data = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    files['project.json'] = data;
    return files;
  }
  if (format === 'coco') {
    const data = exportCoco({ ...project, frames: [] }, options.coco, options.compressed);
    for (let index = 0; index < project.frames.length; index++) {
      const frame = checked(index, yield index);
      const part = exportCoco({ ...project, frames: [frame] }, options.coco, options.compressed);
      data.images.push({ ...part.images[0]!, id: index + 1 });
      for (const item of part.annotations)
        data.annotations.push({ ...item, image_id: index + 1, id: data.annotations.length + 1 });
    }
    files['annotations.json'] = json(data);
  } else {
    let bytes = 0;
    const layout: Layout[] = [];
    files['classes.json'] = json(project.classTemplate);
    if (format === 'yolo') {
      files['data.yaml'] = strToU8(yoloYaml(classes));
      const holes = english
        ? { bridge: 'contours connected with bridges.', fill: 'filled.', cancel: 'none.' }
        : { bridge: 'контуры соединены перемычками.', fill: 'заполнены.', cancel: 'отсутствуют.' };
      readme += (english ? '\nHoles: ' : '\nОтверстия: ') + holes[options.holes];
    } else {
      files['labelmap.txt'] = strToU8(
        [
          '# название:красный,зелёный,синий:части:действия',
          'Фон:0,0,0::',
          ...classes.map((c) => {
            const n = parseInt(c.color.slice(1), 16);
            return (
              c.name.replace(/[:\r\n]/g, ' ') +
              ':' +
              [n >> 16, (n >> 8) & 255, n & 255].join(',') +
              '::'
            );
          }),
        ].join('\n'),
      );
    }
    for (let index = 0; index < project.frames.length; index++) {
      const frame = checked(index, yield index);
      const name = frameName(frame);
      const base = stem(name),
        folder = format === 'yolo' ? 'labels/' : 'masks/',
        ext = format === 'yolo' ? '.txt' : '.png';
      let path = folder + base + ext;
      for (let i = 2; files[path]; i++) path = folder + base + '__' + i + ext;
      const record: Layout = { path, fileName: name, width: frame.width, height: frame.height };
      if (format === 'yolo') {
        const { text, groups } = exportYolo(frame, classes, options.holes);
        files[path] = strToU8(text);
        record.groups = groups;
      } else files[path] = encodePng(frame, classes, format === 'rgb');
      if ((bytes += files[path]!.length) > maxAnnotationBytes)
        throw appError('format', 'Файлы разметки в архиве превышают 512 МиБ.');
      layout.push(record);
    }
    files['layout.json'] = json(layout);
    readme += english
      ? '\nKeep layout.json and classes.json with the annotations for reimport.'
      : '\nДля обратного импорта сохраните layout.json и classes.json вместе с разметкой.';
  }
  files['README.txt'] = strToU8(readme + instructionsSuffix);
  return files;
}
export function exportArchive(project: Project, options: Options, images: Files = {}) {
  const files = archiveEntries(project, options);
  if (options.format === 'project')
    for (const frame of project.frames) {
      const data = images[frame.fileName];
      if (!(data instanceof Uint8Array))
        throw appError('format', 'Нет исходника ' + frame.fileName);
      files['images/' + frame.fileName] = data;
    }
  return zipEntries(files);
}
export function zipEntries(files: Files, limit = maxAnnotationBytes) {
  let annotations = 0;
  let total = 0;
  if (Object.keys(files).length > 50000) throw appError('format', 'Слишком много файлов в архиве.');
  for (const [name, data] of Object.entries(files)) {
    total += data.byteLength;
    if (!name.startsWith('images/') && (annotations += data.byteLength) > limit)
      throw appError('format', 'Файлы разметки в архиве превышают 512 МиБ.');
  }
  if (total > maxArchiveBytes) throw appError('format', 'Размер данных до сжатия превышает 2 ГиБ.');
  return zipSync(files, { level: 4 });
}

function projectArchive(
  files: Files,
  project: Project & { version?: number },
  originals?: ReadonlySet<string>,
): Imported {
  const reserve = maskBudget();
  if (
    project.version !== 1 ||
    !Array.isArray(project.frames) ||
    !project.frames.length ||
    typeof project.name !== 'string' ||
    !['semantic', 'instance'].includes(project.mode)
  )
    throw appError('format', 'Неизвестный формат проекта.');
  delete project.version;
  project.classTemplate = parseTemplate(JSON.stringify(project.classTemplate));
  const images: Files = Object.create(null),
    ids = new Set<string>();
  const sources = new Set<string>();
  for (const frame of project.frames) {
    dimensions(frame.width, frame.height);
    if (
      typeof frame.id !== 'string' ||
      ids.has(frame.id) ||
      !Array.isArray(frame.annotations) ||
      !['done', 'inProgress', 'unannotated'].includes(frame.status)
    )
      throw appError('format', 'Некорректный кадр проекта.');
    ids.add(frame.id);
    const source = JSON.stringify([frame.fileName, frame.pageIndex]);
    if (sources.has(source))
      throw appError('format', 'Повторяется исходник кадра: ' + frame.fileName);
    sources.add(source);
    for (const item of frame.annotations) {
      if (!item.mask) continue;
      const { x, y, width, height } = item.mask;
      const path = 'path' in item.mask ? item.mask.path : undefined;
      if (typeof path !== 'string' || !path.startsWith('masks/') || !files[path])
        throw appError('format', 'Нет данных маски.');
      reserve(width, height);
      item.mask = { x, y, width, height, data: unpack(files[path]!, width * height) };
    }
    const file = files['images/' + safe(frame.fileName)];
    if (originals?.has(frame.fileName)) {
      frame.annotations = checkFrame(frame, project.classTemplate);
      continue;
    }
    if (!file?.length) throw appError('format', 'Нет изображения ' + frame.fileName);
    images[frame.fileName] = file;
    frame.annotations = checkFrame(frame, project.classTemplate);
  }
  return { project, format: 'project', images };
}
function templateFromFiles(files: Files): ClassTemplate {
  if (files['classes.json']) {
    const value = JSON.parse(strFromU8(files['classes.json']));
    return parseTemplate(JSON.stringify(Array.isArray(value) ? { classes: value } : value));
  }
  const classes: AnnotationClass[] = [];
  if (files['labelmap.txt'])
    for (const line of strFromU8(files['labelmap.txt']).split(/\r?\n/)) {
      if (line.startsWith('#') || !line.trim()) continue;
      const [name, rgb] = line.split(':');
      const values = rgb?.split(',').map(Number);
      if (
        !name ||
        !values ||
        values.length !== 3 ||
        values.some((v) => !Number.isInteger(v) || v < 0 || v > 255)
      )
        throw appError('format', 'Неверная палитра labelmap.txt.');
      const color = '#' + values.map((v) => v.toString(16).padStart(2, '0')).join('');
      if (color !== '#000000')
        classes.push({
          ...category(classes.length + 1, name),
          color: color as AnnotationClass['color'],
        });
    }
  return { classes };
}
function readZip(bytes: Uint8Array): Files {
  const directory = zipDirectory(bytes.length);
  let step = directory.next();
  while (!step.done) {
    const [offset, length] = step.value;
    step = directory.next(new DataView(bytes.buffer, bytes.byteOffset + offset, length));
  }
  const files: Files = Object.create(null);
  for (const { name, method, first, end, raw, checksum } of step.value) {
    const packed = bytes.subarray(first, end);
    const data =
      method === 8 ? inflateSync(packed, { out: new Uint8Array(raw + 1) }) : packed.slice();
    if (data.length !== raw || crc(data) !== checksum)
      throw appError('format', 'Повреждена запись ZIP: ' + name);
    files[name] = data;
  }
  return files;
}
export function importFiles(input: Files): Imported {
  let files = input;
  let inputBytes = 0;
  for (const file of Object.values(input)) {
    inputBytes += file.length;
    if (inputBytes > maxArchiveBytes) throw appError('format', 'Размер файлов превышает 2 ГиБ.');
  }
  const zip = Object.keys(input).find((p) => /\.zip$/i.test(p));
  if (zip) {
    if (Object.keys(input).length !== 1) throw appError('format', 'Выберите один архив.');
    files = readZip(input[zip]!);
  }
  return importEntries(files);
}
export function importEntries(files: Files, originals?: ReadonlySet<string>): Imported {
  const reserve = maskBudget();
  const names = Object.keys(files);
  if (!names.length) throw appError('format', 'Не найдены файлы разметки.');
  const root = names[0]!.split('/')[0] + '/';
  if (
    names.every((n) => n.startsWith(root)) &&
    !['labels/', 'masks/'].includes(root) &&
    names.some((n) => /\.(json|ya?ml)$/i.test(n))
  ) {
    files = Object.fromEntries(names.map((n) => [n.slice(root.length), files[n]!]));
  }
  const descriptor = files['project.json'] && JSON.parse(strFromU8(files['project.json']));
  if (descriptor?.frames) return projectArchive(files, descriptor, originals);
  let coco: Imported | undefined;
  for (const [name, bytes] of Object.entries(files)) {
    if (!/\.json$/i.test(name) || name === 'classes.json' || name === 'layout.json') continue;
    const value = name === 'project.json' ? descriptor : JSON.parse(strFromU8(bytes));
    if (value?.images && value.annotations && value.categories) {
      if (coco) throw appError('format', 'Выберите один файл COCO.');
      coco = { project: importCoco(value, reserve), format: 'coco', images: {} };
    }
  }
  if (coco) return coco;
  const template = templateFromFiles(files);
  // Декодер PNG дописывает классы без метаданных в конец списка.
  const pngNamedClasses = template.classes.length;
  const descriptors = readLayout(files);
  const configs = Object.keys(files).filter((p) => /\.ya?ml$/i.test(p));
  if (configs.length > 1) throw appError('format', 'Выберите один файл YAML.');
  const yaml = configs[0];
  const allLabels = Object.keys(files).filter((p) => /\.txt$/i.test(p));
  const inLabels = allLabels.filter((p) => /(^|\/)labels\//i.test(p));
  const labels = inLabels.length
    ? inLabels
    : allLabels.filter((p) => !/^(README|labelmap|classes)\.txt$/i.test(p));
  const masks = Object.keys(files).filter((p) => /\.png$/i.test(p) && !p.startsWith('images/'));
  const frames: Frame[] = [];
  const normalizedFrames: string[] = [];
  let format: Format | undefined;
  if (inLabels.length || yaml || (labels.length && !masks.length)) {
    format = 'yolo';
    readYoloClasses(files, template, labels, yaml);
    for (const path of labels) {
      const meta = descriptors.get(path);
      const frame: Frame = {
        id: path,
        fileName: meta?.fileName ?? path.replace(/^labels\//, ''),
        width: meta?.width ?? 1,
        height: meta?.height ?? 1,
        status: 'unannotated',
        annotations: [],
      };
      if (!meta) normalizedFrames.push(path);
      frames.push(importYolo(strFromU8(files[path]!), frame, template.classes, meta?.groups));
    }
  } else
    for (const path of masks) {
      const meta = descriptors.get(path);
      const decoded = decodePng(
        files[path]!,
        meta?.fileName ?? path.replace(/^masks\//, ''),
        template.classes,
        reserve,
      );
      if (meta && (meta.width !== decoded.frame.width || meta.height !== decoded.frame.height))
        throw appError('format', 'Размеры PNG не совпадают с layout.json.');
      const kind = decoded.rgb ? 'rgb' : 'id';
      if (format && format !== kind)
        throw appError('format', 'Выберите маски одного типа — ID или RGB.');
      format = kind;
      frames.push({ ...decoded.frame, id: path });
    }
  if (!format || !frames.length)
    throw appError(
      'format',
      'Не распознана разметка. Выберите COCO JSON, маски PNG, метки YOLO или ZIP проекта.',
    );
  const classTemplate = parseTemplate(JSON.stringify(template));
  for (const frame of frames) checkFrame(frame, classTemplate);
  return {
    format,
    normalizedFrames,
    ...(format === 'yolo' ? {} : { pngNamedClasses }),
    project: {
      name: 'Импорт',
      frames,
      mode: format === 'yolo' ? 'instance' : 'semantic',
      classTemplate,
    },
    images: {},
  };
}

function readLayout(files: Files) {
  const layout: Layout[] = files['layout.json'] ? JSON.parse(strFromU8(files['layout.json'])) : [];
  const descriptors = new Map<string, Layout>();
  if (!Array.isArray(layout)) throw appError('format', 'Неверный формат layout.json.');
  for (const row of layout) {
    if (
      !row ||
      typeof row.path !== 'string' ||
      !Object.hasOwn(files, safe(row.path)) ||
      descriptors.has(row.path) ||
      typeof row.fileName !== 'string' ||
      !row.fileName.trim() ||
      (row.groups !== undefined && !Array.isArray(row.groups))
    )
      throw appError('format', 'Проверьте пути и группы в layout.json.');
    dimensions(row.width, row.height);
    descriptors.set(row.path, row);
  }
  return descriptors;
}
function readYoloClasses(files: Files, template: ClassTemplate, labels: string[], yaml?: string) {
  if (!template.classes.length && yaml && !files['classes.json'])
    template.classes = readNames(strFromU8(files[yaml]!));
  if (!template.classes.length) {
    const classes = files['classes.txt'];
    if (classes)
      template.classes = strFromU8(classes)
        .trim()
        .split(/\r?\n/)
        .map((name, i) => category(i + 1, name));
    else {
      let max = -1;
      for (const path of labels)
        for (const line of strFromU8(files[path]!).split(/\r?\n/)) {
          if (line.trim()) max = Math.max(max, Number(line.trim().split(/\s+/)[0]));
        }
      if (!Number.isInteger(max) || max > 65535)
        throw appError('format', 'Не удалось определить классы YOLO.');
      for (let i = 0; i <= max; i++) template.classes.push(category(i + 1, 'Класс YOLO ' + i));
    }
  }
}
