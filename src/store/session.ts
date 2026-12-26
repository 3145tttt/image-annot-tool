import { t } from '../language';
import { appError, isAppError } from '../core/model/errors';
import { useSession, dirty, conflicted, flush, schedule, resetSave } from './autosave';
export { useSession, flush, savedCopyRemoved } from './autosave';
import type { Box } from '../core/mask/binary';
import { record, travel, type History } from '../core/history/changes';

import type { Project, Frame, ClassTemplate } from '../core/model/types';
import { demo, scan, type Source } from '../storage/files';
import { restore } from '../storage/project';
import { checkFrame, maskBudget } from '../core/codecs/annotations';
const totals = new WeakMap<Project, number>();
function frameBytes(frame: Frame) {
  let bytes = 0;
  for (const item of frame.annotations) if (item.mask) bytes += item.mask.width * item.mask.height;
  return bytes;
}
function validateChanges(previous: Project, next: Project, changed?: number) {
  const known = totals.get(previous);
  if (changed !== undefined && known !== undefined) {
    const frame = next.frames[changed]!;
    const old = previous.frames[changed]!;
    if (
      old.annotations !== frame.annotations ||
      old.width !== frame.width ||
      old.height !== frame.height
    )
      checkFrame(frame, next.classTemplate, undefined, old);
    let total = known - frameBytes(old);
    const reserve = maskBudget(total);
    for (const item of frame.annotations)
      if (item.mask) total = reserve(item.mask.width, item.mask.height);
    totals.set(next, total);
    return;
  }
  let total = 0;
  const reserve = maskBudget();
  for (const [index, frame] of next.frames.entries()) {
    if (
      previous.classTemplate !== next.classTemplate ||
      previous.frames[index]?.width !== frame.width ||
      previous.frames[index]?.height !== frame.height ||
      previous.frames[index]?.annotations !== frame.annotations
    )
      checkFrame(
        frame,
        next.classTemplate,
        undefined,
        changed === index ? previous.frames[index] : undefined,
      );
    for (const item of frame.annotations)
      if (item.mask) total = reserve(item.mask.width, item.mask.height);
  }
  totals.set(next, total);
}
let history: History = { past: [], future: [] };
export function undo(redo = false) {
  const { project, busy } = getState();
  if (!project || busy) return;
  const result = travel(history, project, redo);
  if (result) {
    setState({ index: result.index });
    change(result.project, false);
    return result.selection;
  }
}
export function toggleMode() {
  if (getState().busy) return false;
  const { project } = getState();
  if (project) change({ ...project, mode: project.mode === 'semantic' ? 'instance' : 'semantic' });
}

const { getState, setState } = useSession;
function change(project: Project, track = true, affected?: Box, selection?: [string[], string[]]) {
  const previous = getState().project;
  if (previous && track)
    record(history, previous, project, getState().index, affected, false, selection);
  schedule(project);
}
export async function openSource(load: () => Promise<Source> | 'demo') {
  if (getState().busy) return;
  setState({ busy: true, error: '' });
  try {
    const pending = load();
    const source = pending === 'demo' ? undefined : await pending;
    await flush();
    if (
      dirty &&
      (!conflicted ||
        !confirm(
          t(
            'Конфликт сохранения. Отказаться от несохранённых правок при успешном открытии другого проекта? Перед этим можно отменить открытие и скачать ZIP.',
          ),
        ))
    )
      return;
    if (!source) {
      const sample = await demo();
      resetSave();
      history = { past: [], future: [] };
      setState({
        ...sample,
        session: getState().session + 1,
        index: 0,
        status: 'Демо · без сохранения',
        browserStorage: false,
      });
      return;
    }
    const { frames, errors } = await scan(source);
    const project: Project = {
      name: source.name,
      frames,
      mode: 'instance',
      classTemplate: { classes: [] },
    };
    const restored = await restore(source, project);
    if (restored === false) return;
    resetSave();
    history = { past: [], future: [] };
    setState({
      source,
      browserStorage: !source.directory || restored === 'browser',
      status: 'Проект открыт',
      project,
      session: getState().session + 1,
      index: 0,
      error: errors.length ? 'Пропущены повреждённые TIFF: ' + errors.join(', ') : '',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    if (
      error instanceof DOMException &&
      ['NotAllowedError', 'SecurityError'].includes(error.name)
    ) {
      setState({
        error: 'Нет доступа к папке. Разрешите чтение и запись или нажмите «Только чтение».',
      });
      return;
    }
    setState({
      error: isAppError(error)
        ? error.message
        : 'Не удалось открыть папку. Выберите папку для чтения или перетащите файлы.',
    });
  } finally {
    setState({ busy: false });
  }
}

export function updateFrame(frame: Frame, affected?: Box, selection?: [string[], string[]]) {
  if (getState().busy) return false;
  const { project, index } = getState();
  if (!project || project.frames[index]?.id !== frame.id) return;
  const frames = project.frames.slice();
  frames[index] = frame;
  const next = { ...project, frames };
  try {
    validateChanges(project, next, index);
  } catch (error) {
    setState({ error: error instanceof Error ? error.message : 'Ошибка проверки разметки.' });
    return false;
  }
  const old = project.frames[index]!;
  // Размеры узнаём при первом просмотре. Это не правка разметки.
  if (
    old.annotations === frame.annotations &&
    old.status === frame.status &&
    (old.width !== frame.width || old.height !== frame.height)
  ) {
    setState({ project: next });
    return true;
  }
  change(next, true, affected, selection);
  return true;
}
export function updateClasses(classTemplate: ClassTemplate) {
  if (getState().busy) return false;
  const { project } = getState();
  if (!project) return;
  const labels = new Map(classTemplate.classes.map((label) => [label.id, label]));
  const removed = new Map<number, string[]>();
  for (const label of project.classTemplate.classes) {
    const nextNames = new Set(labels.get(label.id)?.attributes.map((field) => field.name));
    const missing = label.attributes
      .map((field) => field.name)
      .filter((name) => !nextNames.has(name));
    if (missing.length) removed.set(label.id, missing);
  }
  if (removed.size) {
    for (const frame of project.frames) {
      for (const item of frame.annotations) {
        const name = removed.get(item.classId)?.find((key) => Object.hasOwn(item.attributes, key));
        if (name)
          throw appError(
            'editor',
            'Нельзя переименовать или удалить заполненный атрибут «' +
              name +
              '». Значения сохранены. Оставьте прежнее имя поля.',
          );
      }
    }
  }
  const next = { ...project, classTemplate };
  validateChanges(project, next);
  change(next);
}

export function applyImport(next: Project) {
  if (getState().busy) return false;
  const { project, index } = getState();
  if (!project) return;
  validateChanges(project, next);
  record(history, project, next, index, undefined, true);
  change(next, false);
}

export async function openArchive(source: Source, project: Project) {
  if (getState().busy) return false;
  setState({ busy: true });
  try {
    await flush();
    if (dirty)
      throw appError('storage', 'Не удалось сохранить текущий проект перед открытием архива.');
    if ((await restore(source, project)) === false) return false;
    history = { past: [], future: [] };
    setState({
      source,
      project,
      session: getState().session + 1,
      index: 0,
      browserStorage: true,
      error: '',
    });
    change(project, false);
    return true;
  } finally {
    setState({ busy: false });
  }
}
