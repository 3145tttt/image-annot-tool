import { appError } from '../core/model/errors';
import { projectFile, type Source } from './files';
import { fingerprint, openStorage, projectKey, readProjectText } from './project';

export type Summary = {
  name: string;
  date: number;
  bytes: number;
  frames: number;
  done: number;
  objects: number;
  classes: number;
  valid: boolean;
};
export function summarize(text: string, name: string, file?: File): Summary {
  const info = {
    name,
    date: file?.lastModified ?? 0,
    bytes: file?.size ?? new Blob([text]).size,
    frames: 0,
    done: 0,
    objects: 0,
    classes: 0,
    valid: false,
  };
  try {
    const project = JSON.parse(text);
    if (
      project?.version !== 1 ||
      typeof project.name !== 'string' ||
      !Number.isSafeInteger(project.savedAt) ||
      !['instance', 'semantic'].includes(project.mode) ||
      !Array.isArray(project.frames) ||
      !Array.isArray(project.classTemplate?.classes)
    )
      return info;
    for (const frame of project.frames) {
      if (typeof frame?.id !== 'string' || !Array.isArray(frame.annotations)) return info;
      if (frame.status === 'done') info.done++;
      info.objects += frame.annotations.length;
    }
    info.frames = project.frames.length;
    info.classes = project.classTemplate.classes.length;
    info.valid = true;
    if (!file && Number.isSafeInteger(project.savedAt)) info.date = project.savedAt;
  } catch {
    return info;
  }
  return info;
}
function appPath() {
  return typeof location === 'undefined' ? '/' : new URL('.', location.href).pathname;
}
type Folder = { id: number; handle: FileSystemDirectoryHandle };
export type Saved = Summary & { active: boolean } & (
    | { kind: 'browser'; key: string }
    | { kind: 'disk'; folder: Folder; digest: string }
    | { kind: 'readonly' }
  );
export type Inventory = { items: Saved[]; unavailable: Folder[]; warnings: string[] };

async function folders(db: IDBDatabase) {
  return new Promise<Folder[]>((resolve, reject) => {
    const result: Folder[] = [];
    const tx = db.transaction('folders');
    const request = tx.objectStore('folders').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const entry = cursor.value;
      if (entry.scope === appPath() || (!entry.scope && appPath() === '/'))
        result.push({ id: Number(cursor.key), handle: entry.handle ?? entry });
      cursor.continue();
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(appError('storage', 'Не удалось прочитать список папок.'));
  });
}

export async function rememberFolder(handle: FileSystemDirectoryHandle) {
  const db = await openStorage();
  try {
    for (const folder of await folders(db)) if (await folder.handle.isSameEntry(handle)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('folders', 'readwrite');
      tx.objectStore('folders').add({ handle, scope: appPath() });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(appError('storage', 'Не удалось запомнить папку.'));
    });
  } finally {
    db.close();
  }
}

async function browserSaves(db: IDBDatabase, activeKey?: string) {
  return new Promise<Saved[]>((resolve, reject) => {
    const result: Saved[] = [];
    const tx = db.transaction('projects');
    // Читаем по одной записи, не загружая все маски в память одновременно.
    const request = tx.objectStore('projects').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const key = String(cursor.key);
      let name = 'Неизвестная папка';
      try {
        const [folder, , scope] = JSON.parse(key);
        if (scope && scope !== appPath()) {
          cursor.continue();
          return;
        }
        if (typeof folder === 'string') name = folder;
      } catch {
        name = 'Повреждённая запись';
      }
      result.push({
        ...summarize(cursor.value, name),
        kind: 'browser',
        active: key === activeKey,
        key,
      });
      cursor.continue();
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(appError('storage', 'Не удалось прочитать сохранения браузера.'));
  });
}

export async function inventory(source?: Source): Promise<Inventory> {
  const result: Inventory = { items: [], unavailable: [], warnings: [] };
  let known: Folder[] = [];
  try {
    const db = await openStorage();
    try {
      result.items = await browserSaves(
        db,
        source && !source.demo ? projectKey(source) : undefined,
      );
      known = await folders(db);
    } finally {
      db.close();
    }
  } catch {
    result.warnings.push('Не удалось прочитать хранилище браузера. Показаны доступные файлы.');
  }
  const current = source?.directory;
  if (current) known.push({ id: 0, handle: current });
  let seenCurrent = false;
  for (const folder of known) {
    try {
      const active =
        !!current && (current === folder.handle || (await current.isSameEntry(folder.handle)));
      if (active && seenCurrent) continue;
      if (active) seenCurrent = true;
      const file = await (await folder.handle.getFileHandle(projectFile)).getFile();
      const summary = summarize(await readProjectText(file), folder.handle.name, file);
      result.items.push({
        ...summary,
        kind: 'disk',
        folder,
        active,
        digest: await fingerprint(file),
      });
    } catch (error) {
      if (folder.id || !(error instanceof DOMException && error.name === 'NotFoundError'))
        result.unavailable.push(folder);
    }
  }
  const readonly = source?.files.get(projectFile);
  if (source && !current && readonly) {
    try {
      const summary = summarize(await readProjectText(readonly), source.name, readonly);
      const existing = result.items.find(
        (item) =>
          item.kind === 'disk' &&
          item.name === source.name &&
          item.date === summary.date &&
          item.bytes === summary.bytes,
      );
      if (!existing) result.items.push({ ...summary, kind: 'readonly', active: true });
    } catch {
      result.warnings.push('Файл в папке изменился. Подключите папку заново.');
    }
  }
  result.items.sort((a, b) => b.date - a.date);
  return result;
}

export async function forgetFolder(id?: number) {
  const db = await openStorage();
  try {
    const known = await folders(db);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('folders', 'readwrite');
      const store = tx.objectStore('folders');
      for (const folder of known) if (id === undefined || id === folder.id) store.delete(folder.id);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(appError('storage', 'Не удалось убрать папку из списка.'));
    });
  } finally {
    db.close();
  }
}

export function removable(item: Saved) {
  return item.kind === 'browser' || (item.kind === 'disk' && item.valid);
}
export async function removeSave(item: Saved) {
  if (typeof navigator !== 'undefined' && navigator.locks)
    return navigator.locks.request('segmentation-save', () => removeCurrent(item));
  return removeCurrent(item);
}
async function removeCurrent(item: Saved) {
  if (!removable(item)) throw appError('storage', 'Удаление этой копии недоступно.');
  const changed = appError('storage', 'Сохранение изменилось. Обновите список.');
  if (item.kind === 'disk') {
    const { handle, id } = item.folder;
    const file = await (await handle.getFileHandle(projectFile)).getFile();
    if (
      file.lastModified !== item.date ||
      file.size !== item.bytes ||
      (await fingerprint(file)) !== item.digest
    )
      throw changed;
    await handle.removeEntry(projectFile);
    if (id) await forgetFolder(id);
  } else if (item.kind === 'browser') {
    const db = await openStorage();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('projects', 'readwrite'),
          store = tx.objectStore('projects');
        const read = store.get(item.key);
        read.onsuccess = () => {
          const now = summarize(read.result, item.name);
          if (read.result === undefined || now.date !== item.date || now.bytes !== item.bytes) {
            reject(changed);
            return;
          }
          store.delete(item.key);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(appError('storage', 'Не удалось удалить копию из браузера.'));
      });
    } finally {
      db.close();
    }
  }
}
