import { create } from 'zustand';
import type { Source } from '../storage/files';
import type { Project } from '../core/model/types';
import { rememberFolder } from '../storage/saves';
import { save, conflict, forgetRevision } from '../storage/project';
type Session = {
  session: number;
  source?: Source;
  project?: Project;
  index: number;
  busy: boolean;
  status: string;
  browserStorage: boolean;
  error: string;
};
export const useSession = create<Session>(() => ({
  session: 0,
  index: 0,
  busy: false,
  status: 'Нет проекта',
  browserStorage: false,
  error: '',
}));
const { getState, setState } = useSession;
let timer: number | undefined;
let writing = Promise.resolve();
let revision = 0;
let queued: { source: Source; project: Project; revision: number } | undefined;
export let dirty = false;
let saving = false;
let removed = false;
export let conflicted = false;
export function resetSave() {
  clearTimeout(timer);
  removed = false;
  dirty = false;
  conflicted = false;
}
let indexedFolder: FileSystemDirectoryHandle | undefined;

export async function flush(manual = false) {
  clearTimeout(timer);
  const { source, project } = getState();
  if ((!dirty && !(manual && removed)) || !source || !project) return writing;
  removed = false;
  dirty = false;
  saving = true;
  setState({ status: 'Сохранение…' });
  // Позднее изменение не должно быть перезаписано предыдущей записью.
  const pending = queued !== undefined;
  queued = { source, project, revision };
  if (pending) return writing;
  writing = writing.then(writeQueued);
  return writing;
}
async function writeQueued() {
  if (!queued) return;
  const { source, project, revision: writingRevision } = queued;
  queued = undefined;
  try {
    const destination = await save(source, project);
    const status = {
      disk: 'Сохранено в папку',
      browser: 'Сохранено в IndexedDB',
      fallback: 'Диск недоступен · сохранено в IndexedDB',
    }[destination];
    if (source.directory && destination === 'disk' && indexedFolder !== source.directory) {
      try {
        await rememberFolder(source.directory);
        indexedFolder = source.directory;
      } catch {
        setState({ error: 'Файл записан на диск, но браузер не смог запомнить папку.' });
      }
    }
    if (getState().source === source && revision === writingRevision) {
      conflicted = false;
      setState({ status, browserStorage: destination !== 'disk' });
    }
  } catch (reason) {
    if (getState().source === source && revision === writingRevision) {
      dirty = true;
      conflicted = reason instanceof Error && 'code' in reason && reason.code === 'conflict';
      setState({
        status: 'Ошибка сохранения',
        error: conflicted
          ? conflict
          : 'Не удалось сохранить проект. Проверьте доступ к папке и свободное место.',
      });
    }
  } finally {
    saving = !!queued;
  }
}
export function savedCopyRemoved(browser: boolean) {
  const source = getState().source;
  if (source) forgetRevision(source, browser);
  if (!browser) indexedFolder = undefined;
  if (getState().browserStorage !== browser || dirty) return;
  removed = true;
  setState({ status: 'Копия удалена · сохранить заново', browserStorage: false });
}

export function schedule(project: Project) {
  revision++;
  if (getState().source?.demo) {
    setState({ project });
    return;
  }
  dirty = true;
  setState({ project, status: 'Есть изменения' });
  clearTimeout(timer);
  timer = window.setTimeout(flush, 1700);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flush();
});
window.addEventListener('beforeunload', (event) => {
  if (dirty || saving) {
    void flush();
    event.preventDefault();
    event.returnValue = true;
  }
});
