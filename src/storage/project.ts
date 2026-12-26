import { t } from '../language';
import { verifySize } from './imageSize';
import { appError } from '../core/model/errors';
import { dimensions } from '../core/codecs/rle';
import { maskBudget, pack, unpack, checkFrame } from '../core/codecs/annotations';
import type { SparseMask } from '../core/model/types';
import type { Project } from '../core/model/types';
import { parseTemplate } from '../core/codecs/template';
import { projectFile, type Source } from './files';
const fingerprints = new WeakMap<Blob, string>();
export async function fingerprint(file: Blob) {
  const cached = fingerprints.get(file);
  if (cached) return cached;
  // Ограничиваем временный буфер даже для многостраничного TIFF.
  const block = 4 * 1024 * 1024;
  const hashes = new Uint8Array(32 * Math.ceil(file.size / block));
  for (let offset = 0; offset < file.size; offset += block) {
    const bytes = await file.slice(offset, offset + block).arrayBuffer();
    hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), 32 * (offset / block));
  }
  const digest = await crypto.subtle.digest('SHA-256', hashes);
  const value = btoa(String.fromCharCode(...new Uint8Array(digest)));
  fingerprints.set(file, value);
  return value;
}
export const maxProjectBytes = 256 * 1024 * 1024;
export async function readProjectText(file: File) {
  if (file.size > maxProjectBytes)
    throw appError('storage', 'Размер файла проекта превышает 256 МиБ.');
  return file.text();
}
const frameText = new WeakMap<Project['frames'][number], string>();
const encoded = new WeakMap<Uint8Array, string>();
function encode(mask: SparseMask) {
  let bits = encoded.get(mask.data);
  if (!bits) {
    const bytes: Uint8Array & { toBase64?: () => string } = pack(mask.data);
    if (bytes.toBase64) bits = bytes.toBase64();
    else {
      let text = '';
      for (let i = 0; i < bytes.length; i += 16384)
        text += String.fromCharCode(...bytes.subarray(i, i + 16384));
      bits = btoa(text);
    }
    encoded.set(mask.data, bits);
  }
  return { x: mask.x, y: mask.y, width: mask.width, height: mask.height, bits };
}

const keys = new WeakMap<Source, string>();
const revisions = new WeakMap<
  Source,
  { disk: string | null; local: number | null; damaged?: string | undefined; damagedDisk?: boolean }
>();
export const conflict =
  'Проект изменился в другой вкладке или на диске. Скачайте ZIP и откройте папку заново.';
export function projectKey(source: Source) {
  const cached = keys.get(source);
  if (cached) return cached;
  const entries = [];
  for (const [path, file] of source.files)
    if (/\.(jpe?g|png|bmp|webp|tiff?)$/i.test(path))
      entries.push(JSON.stringify([path, file.size, file.lastModified]));
  const key = JSON.stringify([
    source.name,
    entries.sort(),
    typeof location === 'undefined' ? '/' : new URL('.', location.href).pathname,
  ]);
  keys.set(source, key);
  return key;
}

export function openStorage() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false;
    const open = indexedDB.open('segmentation-projects', 2);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects');
      db.createObjectStore('folders', { autoIncrement: true });
    };
    open.onblocked = () => {
      blocked = true;
      reject(appError('storage', 'Закройте другие вкладки приложения и повторите попытку.'));
    };
    open.onsuccess = () => {
      if (blocked) {
        open.result.close();
        return;
      }
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
    open.onerror = () => reject(appError('storage', 'Не удалось открыть IndexedDB.'));
  });
}

async function database(source: Source, text?: string) {
  const id = projectKey(source);
  const db = await openStorage();
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const transaction = db.transaction('projects', text === undefined ? 'readonly' : 'readwrite');
      const store = transaction.objectStore('projects');
      const request = store.get(id);
      if (text !== undefined) {
        const revision = revisions.get(source);
        // Между проверкой и записью другая вкладка не может изменить эту запись.
        request.onsuccess = () => {
          try {
            const current = request.result;
            if (revision && (current ? JSON.parse(current).savedAt : null) !== revision.local) {
              reject(Object.assign(appError('storage', conflict), { code: 'conflict' }));
              return;
            }
            store.put(text, id);
          } catch {
            reject(appError('storage', 'Не удалось проверить или записать копию в браузере.'));
          }
        };
      }
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(appError('storage', 'Ошибка записи или чтения IndexedDB.'));
    });
  } finally {
    db.close();
  }
}

async function previousCopy(source: Source) {
  const db = await openStorage();
  try {
    const store = db.transaction('projects').objectStore('projects');

    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const read = store.getAllKeys();
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(appError('storage', 'Не удалось проверить прошлые копии.'));
    });
    const [, entries, scope] = JSON.parse(projectKey(source));
    const current = new Set<string>(entries);
    let candidate: string | undefined;
    let largest = 0;
    for (const key of keys) {
      if (typeof key !== 'string') continue;
      try {
        const [name, old, path] = JSON.parse(key);
        if (
          name !== source.name ||
          (path && path !== scope) ||
          !Array.isArray(old) ||
          !old.length ||
          old.length < largest ||
          !old.every((entry) => current.has(entry))
        )
          continue;
        candidate = old.length === largest ? undefined : key;
        largest = old.length;
      } catch {
        continue;
      }
    }
    if (!candidate) return;
    return await new Promise<string | undefined>((resolve, reject) => {
      const read = db.transaction('projects').objectStore('projects').get(candidate);
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(appError('storage', 'Не удалось прочитать предыдущую копию.'));
    });
  } finally {
    db.close();
  }
}
export async function restore(source: Source, project: Project) {
  let disk = source.files.get(projectFile);
  // Сканирование папки могло начаться до завершения записи предыдущей сессии.
  if (source.directory) {
    try {
      disk = await (await source.directory.getFileHandle(projectFile)).getFile();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
      disk = undefined;
    }
  }
  let fallback: string | undefined;
  let local: string | undefined;
  try {
    local = await database(source);
    if (!local) fallback = await previousCopy(source);
  } catch (error) {
    if (!source.directory) throw error;
  }
  const revision = {
    disk: null as string | null,
    local: null as number | null,
    damaged: undefined as string | undefined,
    damagedDisk: false,
  };
  let invalidHeader = false;
  let localDate: number | undefined;
  let baseDisk: string | null | undefined;
  const browserText = local ?? fallback;
  if (browserText) {
    try {
      const header = JSON.parse(browserText);
      localDate = header.savedAt;
      baseDisk = header.baseDisk;
      revision.damagedDisk = !!disk && header.damagedDisk === true;
      if (local) revision.local = header.savedAt;
    } catch {
      // Повторный разбор ниже сообщит об ошибке и предложит исправную копию.
      invalidHeader = true;
    }
  }

  if (
    disk &&
    disk.size > maxProjectBytes &&
    !confirm(t('Файл проекта больше 256 МиБ. Для открытия потребуется много памяти. Продолжить?'))
  )
    return false;
  if (disk) revision.disk = await fingerprint(disk);
  // Старые копии без сведений об исходной версии сравниваем по дате.
  let useLocal = !!browserText && (invalidHeader || !disk || (localDate ?? 0) > disk.lastModified);
  let diskText: string | undefined;
  if (disk && baseDisk !== undefined) {
    useLocal = !disk.size || baseDisk === revision.disk;
    if (!useLocal) {
      revision.damagedDisk = false;
      diskText = await disk.text();
      let baseLocal: number | null | undefined;
      try {
        baseLocal = JSON.parse(diskText).baseLocal;
      } catch {
        revision.damagedDisk = true;
        useLocal = true;
      }
      if (!useLocal && baseLocal !== localDate)
        useLocal = !confirm(
          t('Копии разошлись. ОК — выбрать проект из папки, Отмена — из браузера.') +
            ' ' +
            t(
              'При следующем сохранении другая версия может быть перезаписана. Далее можно отменить открытие.',
            ),
        );
    }
  }
  const text = useLocal ? browserText : (diskText ?? (await disk?.text()));
  if (text === undefined) {
    revisions.set(source, revision);
    return;
  }
  const diskWarning = t(
    'Файл проекта повреждён. Восстановить копию из браузера? Изменения будут сохраняться в браузере, файл останется без изменений.',
  );
  if (revision.damagedDisk && !confirm(diskWarning)) return false;
  try {
    if ((await restoreText(text, source, project, useLocal)) === false) return false;
  } catch (error) {
    if (!disk || !browserText || revision.damagedDisk) throw error;
    if (useLocal) {
      if (
        !confirm(
          t(
            'Не удалось восстановить копию из браузера. Открыть проект из папки? Копия в браузере останется без изменений.',
          ),
        )
      )
        return false;
      if ((await restoreText(diskText ?? (await disk.text()), source, project, false)) === false)
        return false;
      revision.damaged = local;
      useLocal = false;
    } else {
      if (!confirm(diskWarning)) return false;
      if ((await restoreText(browserText, source, project, true)) === false) return false;
      revision.damagedDisk = true;
      useLocal = true;
    }
  }
  revisions.set(source, revision);
  return useLocal ? ('browser' as const) : ('disk' as const);
}

async function restoreText(text: string, source: Source, project: Project, useLocal: boolean) {
  let saved: Project & { version: number };
  try {
    const reserve = maskBudget();
    const bytes: Uint8ArrayConstructor & { fromBase64?: (text: string) => Uint8Array } = Uint8Array;
    saved = JSON.parse(text, (key, value) => {
      if (key !== 'mask' || typeof value?.bits !== 'string') return value;
      const { x, y, width, height, bits } = value;
      reserve(width, height);
      return {
        x,
        y,
        width,
        height,
        data: unpack(
          bytes.fromBase64
            ? bytes.fromBase64(bits)
            : Uint8Array.from(atob(bits), (c) => c.charCodeAt(0)),
          width * height,
        ),
      };
    });
  } catch {
    throw appError('storage', t('Файл проекта повреждён. Автозапись отменена.'));
  }
  if (
    saved?.version !== 1 ||
    !Array.isArray(saved.frames) ||
    new Set(saved.frames.map((frame) => frame?.id)).size !== saved.frames.length ||
    saved.frames.some(
      (frame) =>
        !frame ||
        typeof frame.id !== 'string' ||
        !['unannotated', 'inProgress', 'done'].includes(frame.status) ||
        !Array.isArray(frame.annotations),
    )
  )
    throw appError(
      'storage',
      t('Этот проект содержит неподдерживаемые данные. Файл оставлен без изменений.'),
    );
  const available = new Set(project.frames.map((frame) => frame.id));
  const missing = saved.frames.filter((frame) => !available.has(frame.id));
  if (
    missing.length &&
    !confirm(
      t('Недоступно кадров:') +
        ' ' +
        missing.length +
        t('. При сохранении их разметка и статусы будут удалены. Продолжить?'),
    )
  )
    return false;
  const template = parseTemplate(JSON.stringify(saved.classTemplate));
  if (
    !confirm(
      t('Найден проект') +
        ' ' +
        (useLocal ? t('в браузере') : t('в папке')) +
        t('. Восстановить разметку, классы и статусы? Отмена сохранит текущую сессию.'),
    )
  )
    return false;
  const hashes = (saved as Project & { fingerprints?: Record<string, string> }).fingerprints;
  const metadata = (saved as Project & { originals?: Record<string, [number, number]> }).originals;
  for (const frame of saved.frames) {
    const file = source.files.get(frame.fileName);
    const original = metadata?.[frame.fileName];
    if (file && hashes?.[frame.fileName] && hashes[frame.fileName] !== (await fingerprint(file)))
      throw appError('storage', 'Исходник изменился: ' + frame.fileName);
    if (
      file &&
      original &&
      (original[0] !== file.size ||
        (!hashes?.[frame.fileName] && original[1] !== file.lastModified))
    )
      throw appError(
        'storage',
        'Исходник изменился: ' + frame.fileName + '. Проверьте соответствие разметки.',
      );
  }
  const previous = new Map(saved.frames.map((frame) => [frame.id, frame]));
  for (const frame of project.frames) {
    const old = previous.get(frame.id);
    if (!old) continue;
    if (old.fileName !== frame.fileName || old.pageIndex !== frame.pageIndex)
      throw appError('storage', 'Несовпадение исходника кадра.');
    if (old.width || old.height || old.annotations.length) dimensions(old.width, old.height);
    if (frame.width && old.width && (frame.width !== old.width || frame.height !== old.height))
      throw appError('storage', 'Изменились размеры кадра: ' + frame.fileName);
    if (!frame.width && old.width) {
      const file = source.files.get(frame.fileName);
      if (!file) throw appError('storage', 'Нет исходника ' + frame.fileName);
      await verifySize(file, old.width, old.height);
    }
    old.annotations = checkFrame(old, template);
  }
  project.classTemplate = template;
  project.mode = saved.mode === 'semantic' ? 'semantic' : 'instance';
  for (const frame of project.frames) {
    const old = previous.get(frame.id);
    if (!old) continue;
    frame.status = old.status;
    frame.annotations = old.annotations;
    if (!frame.width && Number.isSafeInteger(old.width) && Number.isSafeInteger(old.height)) {
      frame.width = old.width;
      frame.height = old.height;
    }
  }
}

export function forgetRevision(source: Source, browser: boolean) {
  const revision = revisions.get(source);
  if (browser && revision) delete revision.damaged;
  if (!browser && revision) delete revision.damagedDisk;
  if (revision) revision[browser ? 'local' : 'disk'] = null;
}

export async function save(source: Source, project: Project) {
  if (typeof navigator !== 'undefined' && navigator.locks)
    return navigator.locks.request('segmentation-save', () => writeProject(source, project));
  return writeProject(source, project);
}
async function writeProject(source: Source, project: Project) {
  const revision = revisions.get(source);
  const changed = Object.assign(appError('storage', conflict), { code: 'conflict' as const });
  const savedAt = Math.max(Date.now(), (revision?.local ?? 0) + 1);
  const reserve = maskBudget();
  const hashes: Record<string, string> = Object.create(null);
  const originals: Record<string, [number, number]> = Object.create(null);
  for (const frame of project.frames) {
    const file = source.files.get(frame.fileName);
    for (const { mask } of frame.annotations) if (mask) reserve(mask.width, mask.height);
    if (file && (frame.annotations.length || frame.status !== 'unannotated'))
      hashes[frame.fileName] = await fingerprint(file);
    if (file) originals[frame.fileName] = [file.size, file.lastModified];
  }
  const header = JSON.stringify({
    ...project,
    frames: undefined,
    version: 1,
    savedAt,
    baseDisk: revision?.disk,
    baseLocal: revision?.local,
    damagedDisk: revision?.damagedDisk || undefined,
    originals,
    fingerprints: hashes,
  });
  // Кадры неизменяемы. Повторно кодируем только заменённые кадры.
  const frames = project.frames.map((frame) => {
    let text = frameText.get(frame);
    if (!text) {
      text = JSON.stringify(frame, (key, value) =>
        key === 'mask' && value?.data instanceof Uint8Array ? encode(value) : value,
      );
      frameText.set(frame, text);
    }
    return text;
  });
  const text = header.slice(0, -1) + ',"frames":[' + frames.join(',') + ']}';
  if (revision && source.directory && !revision.damagedDisk) {
    const current = await database(source).catch(() => undefined);
    if (
      revision.damaged !== undefined
        ? current !== revision.damaged
        : (current ? JSON.parse(current).savedAt : null) !== revision.local
    )
      throw changed;
  }
  if (source.directory && !revision?.damagedDisk) {
    try {
      const expected = revision ? await fingerprint(new Blob([text])) : undefined;
      const handle = await source.directory.getFileHandle(projectFile, {
        create: revision?.disk == null,
      });
      async function checkDisk() {
        if (!revision) return;
        const file = await handle.getFile();
        if (revision.disk === null ? file.size !== 0 : (await fingerprint(file)) !== revision.disk)
          throw changed;
      }
      await checkDisk();
      // В поддерживающих браузерах исключаем параллельную запись через другой handle.
      const options = { keepExistingData: false, mode: 'exclusive' };
      const stream = await handle.createWritable(options);
      try {
        await stream.write(text);
        // До close изменения находятся во временном файле, запись ещё можно отменить.
        await checkDisk();
        await stream.close();
      } catch (error) {
        try {
          await stream.abort();
        } catch {
          // После ошибки записи поток уже может быть закрыт. Сохраняем исходную причину.
          throw error;
        }
        throw error;
      }
      if (revision && expected) revision.disk = expected;
      return 'disk' as const;
    } catch (error) {
      if (
        error === changed ||
        (error instanceof DOMException &&
          (error.name === 'NotFoundError' || error.name === 'NoModificationAllowedError'))
      )
        throw changed;
    }
  }
  if (revision?.damaged !== undefined) throw changed;
  await database(source, text);
  if (revision) revision.local = savedAt;
  return source.directory ? ('fallback' as const) : ('browser' as const);
}
