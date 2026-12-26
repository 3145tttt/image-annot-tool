import { encodePng } from '../core/codecs/png';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { annotation, category } from '../core/codecs/common';
import type { Project } from '../core/model/types';
import { projectFile, type Source } from './files';
import { projectKey, restore, save } from './project';

const frame = {
  id: 'кадр.png',
  fileName: 'кадр.png',
  width: 10,
  height: 8,
  status: 'unannotated' as const,
  annotations: [],
};
const project: Project = {
  name: 'Срезы',
  mode: 'semantic',
  classTemplate: { locked: true, classes: [category(7, 'Ядро')] },
  frames: [
    {
      ...frame,
      status: 'done',
      annotations: [
        {
          ...annotation('1', 7, 0),
          crowd: true,
          locked: true,
          mask: { x: 2, y: 1, width: 3, height: 3, data: Uint8Array.of(1, 1, 1, 1, 0, 1, 1, 1, 1) },
        },
      ],
    },
    { ...frame, id: 'b.jpg', fileName: 'b.jpg' },
  ],
};
const browser: Source = {
  name: project.name,
  files: new Map([
    [frame.id, new File(['a'], frame.id, { lastModified: 1 })],
    ['b.jpg', new File(['b'], 'b.jpg', { lastModified: 2 })],
  ]),
};
const confirm = vi.fn(() => true);
beforeEach(() => {
  confirm.mockReset();
  vi.stubGlobal('confirm', confirm);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// Имитируем только границы API браузера. Сериализацию и выбор копии делает project.ts.
function stubIndexedDB(beforeWrite?: (records: Map<string, string>) => void) {
  const records = new Map<string, string>();
  const close = vi.fn();
  function read<T>(result: T) {
    const request = { result, onsuccess: null as (() => void) | null };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  }
  const db = {
    close,
    transaction(name: string, mode: string) {
      if (mode === 'readwrite') beforeWrite?.(records);
      expect(name).toBe('projects');
      const transaction = {
        objectStore: () => ({
          get: (key: string) => read(records.get(key)),
          getAllKeys: () => read([...records.keys()]),
          put: (text: string, key: string) => {
            records.set(key, text);
            return { result: key };
          },
        }),
        oncomplete: null as (() => void) | null,
      };
      queueMicrotask(() => queueMicrotask(() => transaction.oncomplete?.()));
      return transaction;
    },
  };
  vi.stubGlobal('indexedDB', {
    open() {
      const request = { result: db, onsuccess: null as (() => void) | null };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  return { records, close };
}

function diskSource() {
  let text = '';
  let pending = '';
  const stream = {
    write: vi.fn(async (value: string) => {
      pending = value;
    }),
    close: vi.fn(async () => {
      text = pending;
    }),
    abort: vi.fn().mockResolvedValue(undefined),
  };
  const getFileHandle = vi.fn().mockResolvedValue({
    createWritable: async () => stream,
    getFile: async () => new File([text], projectFile, { lastModified: 100 }),
  });
  const directory: Partial<FileSystemDirectoryHandle> = { getFileHandle };
  return {
    source: { ...browser, directory: directory as FileSystemDirectoryHandle },
    stream,
    getFileHandle,
    changeFile(value: string) {
      text = value;
    },
  };
}

test('Ключ проекта учитывает папку и пути изображений, игнорирует порядок и служебные файлы', () => {
  const files = new Map([...browser.files].reverse());
  files.set(projectFile, new File(['разметка'], projectFile));
  expect(projectKey({ ...browser, files })).toBe(projectKey(browser));
  expect(projectKey({ ...browser, name: 'Другая' })).not.toBe(projectKey(browser));
  const changed = new Map(files);
  changed.delete(frame.id);
  changed.set('другой/' + frame.id, browser.files.get(frame.id)!);
  expect(projectKey({ ...browser, files: changed })).not.toBe(projectKey(browser));
});

test('Запись на диск закрывается после записи, маска с дыркой восстанавливается по ID кадра', async () => {
  const { source, stream, getFileHandle } = diskSource();
  source.files = new Map(source.files);
  source.files.set(frame.id, new File([encodePng(frame, [], false)], frame.id));
  expect(await save(source, project)).toBe('disk');
  expect(getFileHandle).toHaveBeenCalledWith(projectFile, { create: true });
  expect(stream.write).toHaveBeenCalledBefore(stream.close);
  expect(stream.abort).not.toHaveBeenCalled();
  const saved = JSON.parse(stream.write.mock.calls[0]![0]);
  expect(saved.frames[0].annotations[0].mask).toEqual({
    x: 2,
    y: 1,
    width: 3,
    height: 3,
    bits: '7wE=',
  });
  const target: Project = {
    name: project.name,
    mode: 'instance',
    classTemplate: { classes: [] },
    frames: [{ ...project.frames[1]! }, { ...frame, width: 0, height: 0 }],
  };
  await restore(source, target);
  expect(target).toEqual({ ...project, frames: [...project.frames].reverse() });
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('в папке'));
});

test('Ошибка записи вызывает abort, копия из IndexedDB восстанавливается без потери маски', async () => {
  const { records, close } = stubIndexedDB();
  const { source, stream } = diskSource();
  stream.write.mockRejectedValueOnce(Error('Нет места'));
  expect(await save(source, project)).toBe('fallback');
  expect(stream.abort).toHaveBeenCalledOnce();
  expect(stream.close).not.toHaveBeenCalled();
  expect(records.has(projectKey(source))).toBe(true);
  const target = { ...project, frames: [{ ...frame }, { ...project.frames[1]! }] };
  await restore(source, target);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('в браузере'));
  expect(target).toEqual(project);
  expect(close).toHaveBeenCalledTimes(2);
});

test.each([50, 150])(
  'При savedAt=%i выбирается более свежая копия, время файла равно 100',
  async (savedAt) => {
    const { records } = stubIndexedDB();
    const { source } = diskSource();
    await save(source, project);
    records.set(
      projectKey(source),
      JSON.stringify({
        ...project,
        version: 1,
        savedAt,
        mode: 'instance',
        frames: [frame, project.frames[1]],
      }),
    );
    const target = structuredClone(project);
    await restore(source, target);
    expect(target.mode).toBe(savedAt > 100 ? 'instance' : 'semantic');
    expect(target.frames[0]!.annotations).toHaveLength(savedAt > 100 ? 0 : 1);
  },
);

test.each([true, false])(
  'Отказ от восстановления оставляет проект неизменным, есть пропуски — %s',
  async (missing) => {
    stubIndexedDB();
    await save(browser, project);
    const target: Project = {
      name: project.name,
      mode: 'instance',
      classTemplate: { classes: [] },
      frames: missing ? [{ ...frame }] : [{ ...frame }, { ...project.frames[1]! }],
    };
    const before = structuredClone(target);
    confirm.mockReturnValueOnce(false);
    expect(await restore(browser, target)).toBe(false);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(missing ? 'Недоступно кадров: 1' : 'Восстановить'),
    );
    expect(target).toEqual(before);
  },
);

test.each([
  ['оборванный JSON', '{', /повреждён/],
  ['неизвестная версия', '{"version":42,"frames":[]}', /неподдерживаемые/],
  ['длина маски', '{"mask":{"width":9,"height":3,"bits":"AQ=="}}', /повреждён/],
] as const)('Повреждённая копия остаётся на месте — %s', async (_, text, error) => {
  const { records } = stubIndexedDB();
  records.set(projectKey(browser), text);
  await expect(restore(browser, structuredClone(project))).rejects.toThrow(error);
  expect(confirm).not.toHaveBeenCalled();
  expect(records.get(projectKey(browser))).toBe(text);
});

test('Вторая вкладка не перезаписывает изменения первой', async () => {
  stubIndexedDB();
  const first = { ...browser },
    second = { ...browser };
  await restore(first, structuredClone(project));
  await restore(second, structuredClone(project));
  await save(first, project);
  await expect(save(second, project)).rejects.toThrow(/другой вкладке/);
});

test.each([true, false])('Разошедшиеся копии требуют выбора, выбрана папка — %s', async (disk) => {
  stubIndexedDB();
  const { source, getFileHandle } = diskSource();
  await save(source, project);
  const readonly = { ...browser, files: new Map(browser.files) };
  readonly.files.set(projectFile, await (await getFileHandle()).getFile());
  await restore(source, structuredClone(project));
  await restore(readonly, structuredClone(project));
  await save(source, { ...project, mode: 'instance' });
  await save(readonly, project);
  confirm.mockClear();
  confirm.mockReturnValueOnce(disk);
  const target = structuredClone(project);
  await restore({ ...source }, target);
  expect(confirm).toHaveBeenNthCalledWith(1, expect.stringContaining('Копии разошлись'));
  expect(target.mode).toBe(disk ? 'instance' : 'semantic');
});

test.each(['подготовки', 'записи'])(
  'Изменение файла во время %s прерывает сохранение',
  async (stage) => {
    const { records } = stubIndexedDB();
    const { source, stream, changeFile, getFileHandle } = diskSource();
    await save(source, project);
    await restore(source, structuredClone(project));
    const external = 'Новая версия из другой программы';
    stream.write.mockClear();
    stream.close.mockClear();
    if (stage === 'подготовки') {
      const file = new File(['b'], 'b.jpg', { lastModified: 2 });
      source.files = new Map(source.files);
      source.files.set('b.jpg', file);
      vi.spyOn(file, 'slice').mockImplementationOnce(() => {
        changeFile(external);
        return new Blob(['b']);
      });
    } else stream.write.mockImplementationOnce(async () => changeFile(external));
    const next = structuredClone(project);
    next.frames[1]!.status = 'done';
    await expect(save(source, next)).rejects.toMatchObject({ code: 'conflict' });
    if (stage === 'подготовки') expect(stream.write).not.toHaveBeenCalled();
    else expect(stream.abort).toHaveBeenCalledOnce();
    expect(stream.close).not.toHaveBeenCalled();
    expect(records.size).toBe(0);
    expect(await (await (await getFileHandle()).getFile()).text()).toBe(external);
  },
);

test('Последовательные записи в браузер и папку не создают ложный конфликт', async () => {
  stubIndexedDB();
  const { source, getFileHandle } = diskSource();
  await save(source, project);
  const readonly = { ...browser, files: new Map(browser.files) };
  readonly.files.set(projectFile, await (await getFileHandle()).getFile());
  await restore(readonly, structuredClone(project));
  await save(readonly, { ...project, mode: 'instance' });
  const target = structuredClone(project);
  await restore(source, target);
  expect(target.mode).toBe('instance');
  await save(source, project);
  await save(source, project);
  confirm.mockClear();
  await restore({ ...source }, target);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('в папке'));
  expect(target.mode).toBe('semantic');
});

test('Добавление изображения не теряет разметку прежнего набора', async () => {
  stubIndexedDB();
  await save({ ...browser }, project);
  const files = new Map(browser.files);
  files.set('c.png', new File(['c'], 'c.png'));
  const target = structuredClone(project);
  target.frames[0]!.annotations = [];
  target.frames.push({ ...frame, id: 'c.png', fileName: 'c.png' });
  const source = { ...browser, files };
  await restore(source, target);
  expect(target.frames[0]).toEqual(project.frames[0]);
  expect(target.frames[2]!.annotations).toEqual([]);
  await expect(save(source, target)).resolves.toBe('browser');
});

test('Подмена размеченного изображения с теми же размером и датой блокирует восстановление', async () => {
  stubIndexedDB();
  await save(browser, project);
  const files = new Map(browser.files);
  files.set(frame.id, new File(['z'], frame.id, { lastModified: 1 }));
  await expect(restore({ ...browser, files }, structuredClone(project))).rejects.toThrow(
    /изменился/,
  );
});
test('После добавления кадра находит новую копию поверх старого файла', async () => {
  stubIndexedDB();
  const { source, getFileHandle, stream } = diskSource();
  await save(source, { ...project, mode: 'instance' });
  await save({ ...browser }, project);
  const files = new Map(source.files);
  files.set('c.png', new File(['c'], 'c.png'));
  const next = { ...source, files };
  const target = structuredClone(project);
  await restore(next, target);
  expect(target.mode).toBe('semantic');
  getFileHandle.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
  expect(await save(next, target)).toBe('fallback');
  expect(stream.write).toHaveBeenCalledOnce();
});
test('Повтор кадра запрещён', async () => {
  const { records } = stubIndexedDB();
  records.set(
    projectKey(browser),
    JSON.stringify({ ...project, version: 1, frames: [frame, frame] }),
  );
  await expect(restore(browser, structuredClone(project))).rejects.toThrow();
});
test('Восстановление отклоняет неизвестный заголовок до изменения проекта', async () => {
  stubIndexedDB();
  const source = { ...browser };
  await save(source, project);
  const target = structuredClone(project);
  target.frames[0] = { ...frame, width: 0, height: 0 };
  const before = structuredClone(target);
  await expect(restore(source, target)).rejects.toThrow();
  expect(target).toEqual(before);
});

test('Повреждённая запись браузера не блокирует диск и остаётся нетронутой', async () => {
  const { records } = stubIndexedDB();
  const { source } = diskSource();
  await save(source, project);
  records.set(projectKey(source), '{');
  const target = { ...structuredClone(project), mode: 'instance' as const };
  await restore(source, target);
  expect(target.mode).toBe('semantic');
  expect(await save(source, target)).toBe('disk');
  expect(records.get(projectKey(source))).toBe('{');
});
test('Восстановление сообщает о браузерной копии при доступной папке', async () => {
  stubIndexedDB();
  const { source } = diskSource();
  await save(source, project);
  await save({ ...browser }, project);
  expect(await restore(source, structuredClone(project))).toBe('browser');
});
test('Одинаковые имена при переносе файлов отклоняются', async () => {
  const { selected } = await import('./files');
  const file = Object.assign(new File(['a'], 'x.png'), { webkitRelativePath: '' });
  expect(() => selected([file, file])).toThrow(/Повторяется/);
});
test('При повреждённых битах маски можно восстановить файл из папки', async () => {
  const { records } = stubIndexedDB();
  const { source } = diskSource();
  await save(source, project);
  await save({ ...browser }, project);
  const key = projectKey(source);
  const broken = records.get(key)!.replace('7wE=', 'AQ==');
  records.set(key, broken);
  expect(await restore(source, structuredClone(project))).toBe('disk');
  expect(records.get(key)).toBe(broken);
});

test('Встроенный Base64 применяется к маске в обе стороны', async () => {
  stubIndexedDB();
  const encode = vi.fn(function (this: Uint8Array) {
    return btoa(String.fromCharCode(...this));
  });
  const decode = vi.fn((text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  const oldEncode = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64');
  const oldDecode = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
  try {
    Object.defineProperty(Uint8Array.prototype, 'toBase64', { configurable: true, value: encode });
    Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: decode });
    const source = { ...browser };
    await save(source, structuredClone(project));
    const target = structuredClone(project);
    await restore(source, target);
    expect(target).toEqual(project);
    expect(encode).toHaveReturnedWith('7wE=');
    expect(decode).toHaveBeenCalledWith('7wE=');
  } finally {
    if (oldEncode) Object.defineProperty(Uint8Array.prototype, 'toBase64', oldEncode);
    else Reflect.deleteProperty(Uint8Array.prototype, 'toBase64');
    if (oldDecode) Object.defineProperty(Uint8Array, 'fromBase64', oldDecode);
    else Reflect.deleteProperty(Uint8Array, 'fromBase64');
  }
});

test('Повреждение файла не блокирует браузерную копию и не разрешает перезапись диска', async () => {
  stubIndexedDB();
  const { source, stream, changeFile } = diskSource();
  await save(source, project);
  await restore(source, structuredClone(project));
  stream.write.mockRejectedValueOnce(Error('Нет места'));
  await save(source, { ...project, mode: 'instance' });
  changeFile('{');
  stream.write.mockClear();
  const target = structuredClone(project);
  expect(await restore(source, target)).toBe('browser');
  expect(target.mode).toBe('instance');
  expect(await save(source, target)).toBe('fallback');
  expect(await restore({ ...source }, structuredClone(project))).toBe('browser');
  expect(stream.write).not.toHaveBeenCalled();
});

test('Без Web Locks проверка ревизии учитывает запись перед началом транзакции', async () => {
  vi.stubGlobal('navigator', {});
  const source = { ...browser };
  const key = projectKey(source);
  const other = JSON.stringify({ savedAt: 123 });
  const { records } = stubIndexedDB((data) => data.set(key, other));
  await restore(source, structuredClone(project));
  await expect(save(source, project)).rejects.toThrow(/другой вкладке/);
  expect(records.get(key)).toBe(other);
});
