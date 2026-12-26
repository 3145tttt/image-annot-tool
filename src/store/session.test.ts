import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Project } from '../core/model/types';
import type { Source } from '../storage/files';
import { save, restore } from '../storage/project';

vi.mock('../storage/project', async () => ({
  ...(await vi.importActual<typeof import('../storage/project')>('../storage/project')),
  save: vi.fn(),
  restore: vi.fn(),
}));
const source: Source = { name: 'Срезы', files: new Map() };
const project: Project = {
  name: source.name,
  mode: 'instance',
  classTemplate: { classes: [] },
  frames: ['a', 'b'].map((id) => ({
    id,
    fileName: id + '.png',
    width: 20,
    height: 30,
    status: 'unannotated',
    annotations: [],
  })),
};

let session: typeof import('./session');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: true }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout }));
  vi.mocked(save).mockReset().mockResolvedValue('browser');
  vi.mocked(restore).mockReset().mockResolvedValue(undefined);
  session = await import('./session');
  await session.openArchive(source, structuredClone(project));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('Несколько изменений объединяются в одну запись после паузы', async () => {
  await vi.advanceTimersByTimeAsync(1200);
  session.toggleMode();
  await vi.advanceTimersByTimeAsync(1200);
  session.updateFrame({ ...project.frames[0]!, status: 'done' });
  await vi.advanceTimersByTimeAsync(1499);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(501);
  expect(save).toHaveBeenCalledExactlyOnceWith(source, session.useSession.getState().project);
  expect(session.useSession.getState()).toMatchObject({
    browserStorage: true,
    status: 'Сохранено в IndexedDB',
  });
  await session.flush();
  expect(save).toHaveBeenCalledOnce();
});

test('Вторая запись ждёт завершения первой и сохраняет последнюю версию', async () => {
  let finish!: () => void;
  vi.mocked(save).mockReturnValueOnce(
    new Promise<'disk'>((resolve) => {
      finish = () => resolve('disk');
    }),
  );
  const first = session.flush();
  await Promise.resolve();
  session.toggleMode();
  const second = session.flush();
  await Promise.resolve();
  expect(save).toHaveBeenCalledOnce();
  finish();
  await Promise.all([first, second]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(vi.mocked(save).mock.calls.map(([, state]) => state.mode)).toEqual([
    'instance',
    'semantic',
  ]);
  expect(session.useSession.getState().browserStorage).toBe(true);
});

test('Ошибка записи не даёт закрыть проект, повторная запись сохраняет правки', async () => {
  session.toggleMode();
  vi.mocked(save).mockRejectedValueOnce(Error('Нет места'));
  await expect(session.openArchive(source, { ...project, name: 'Другой' })).rejects.toThrow(
    /сохранить/,
  );
  expect(session.useSession.getState()).toMatchObject({
    project: { name: source.name, mode: 'semantic' },
    status: 'Ошибка сохранения',
  });
  await session.flush();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(source, session.useSession.getState().project);
  expect(session.useSession.getState().status).toBe('Сохранено в IndexedDB');
});

test('Скрытие вкладки сразу запускает сохранение без дублирования по таймеру', async () => {
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  expect(save).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2500);
  expect(save).toHaveBeenCalledOnce();
});

test('Отмена открытия сохраняет историю, успешная смена проекта очищает её', async () => {
  session.toggleMode();
  vi.mocked(restore).mockResolvedValueOnce(false);
  const next = { ...project, name: 'Другой', mode: 'semantic' as const };
  expect(await session.openArchive(source, next)).toBe(false);
  session.undo();
  expect(session.useSession.getState().project).toEqual(project);
  expect(await session.openArchive(source, next)).toBe(true);
  session.undo(true);
  expect(session.useSession.getState().project).toBe(next);
  expect(session.useSession.getState().session).toBe(2);
});

test('Запоздавшая правка другого кадра игнорируется, Undo возвращает нужный кадр', () => {
  session.updateFrame({ ...project.frames[0]!, status: 'done' });
  session.useSession.setState({ index: 1 });
  session.updateFrame({ ...project.frames[0]!, status: 'inProgress' });
  expect(session.useSession.getState().project?.frames[1]).toEqual(project.frames[1]);
  session.undo();
  expect(session.useSession.getState()).toMatchObject({ index: 0, project });
  session.undo(true);
  expect(session.useSession.getState().project?.frames[0]?.status).toBe('done');
});

test('Ошибки выбора папки не заменяют текущую сессию и снимают блокировку', async () => {
  await session.openSource(async () => {
    throw new DOMException('Отказ', 'NotAllowedError');
  });
  expect(session.useSession.getState()).toMatchObject({
    busy: false,
    project,
    error: expect.stringMatching(/Нет доступа/),
  });
  await session.openSource(async () => {
    throw new DOMException('Отмена', 'AbortError');
  });
  expect(session.useSession.getState()).toMatchObject({ busy: false, project, error: '' });
});

test('Изменение типа заполненного атрибута не повреждает проект', () => {
  const label = { id: 1, name: 'А', color: '#112233' as const };
  session.updateClasses({
    classes: [{ ...label, attributes: [{ name: 'Размер', type: 'text' }] }],
  });
  session.updateFrame({
    ...project.frames[0]!,
    annotations: [
      {
        id: 'a',
        classId: 1,
        zOrder: 0,
        visible: true,
        locked: false,
        occluded: false,
        crowd: false,
        attributes: { Размер: 'Большой' },
        mask: { x: 0, y: 0, width: 1, height: 1, data: Uint8Array.of(1) },
      },
    ],
  });
  const before = session.useSession.getState().project;
  expect(() =>
    session.updateClasses({
      classes: [{ ...label, attributes: [{ name: 'Размер', type: 'number' }] }],
    }),
  ).toThrow(/Размер/);
  expect(session.useSession.getState().project).toBe(before);
});
test('Во время открытия правки блокируются', () => {
  session.useSession.setState({ busy: true });
  session.toggleMode();
  expect(session.useSession.getState().project).toEqual(project);
});
test('Удалённая копия появляется снова только после явного сохранения', async () => {
  await session.flush();
  vi.mocked(save).mockClear();
  session.savedCopyRemoved(true);
  await session.flush();
  expect(save).not.toHaveBeenCalled();
  await session.flush(true);
  expect(save).toHaveBeenCalledOnce();
});

test('Переименование заполненного поля на другом кадре не скрывает значение', async () => {
  const label = { id: 1, name: 'А', color: '#112233' as const };
  const template = (name: string): Project['classTemplate'] => ({
    classes: [{ ...label, attributes: [{ name, type: 'checkbox' }] }],
  });
  session.updateClasses(template('Проверено'));
  session.useSession.setState({ index: 1 });
  session.updateFrame({
    ...project.frames[1]!,
    annotations: [
      {
        id: 'a',
        classId: 1,
        zOrder: 0,
        visible: true,
        locked: false,
        occluded: false,
        crowd: false,
        attributes: { Проверено: false },
        mask: { x: 0, y: 0, width: 1, height: 1, data: Uint8Array.of(1) },
      },
    ],
  });
  session.useSession.setState({ index: 0 });
  await session.flush();
  const before = session.useSession.getState().project;
  expect(() => session.updateClasses(template('Оценено'))).toThrow(/Проверено/);
  expect(session.useSession.getState().project).toBe(before);
  await session.flush();
  expect(save).toHaveBeenCalledOnce();
  session.undo();
  expect(session.useSession.getState().project!.frames[1]!.annotations).toHaveLength(0);
});

test('Уточнение размеров кадра не вызывает запись и не ломает отмену', async () => {
  await session.flush();
  const frame = { ...project.frames[0]!, width: 0, height: 0 };
  session.useSession.setState({ project: { ...project, frames: [frame] } });
  session.updateFrame({ ...frame, width: 23, height: 34 });
  await vi.advanceTimersByTimeAsync(2000);
  expect(save).toHaveBeenCalledOnce();
  session.updateFrame({ ...session.useSession.getState().project!.frames[0]!, status: 'done' });
  session.undo();
  expect(session.useSession.getState().project!.frames[0]).toMatchObject({
    width: 23,
    height: 34,
    status: 'unannotated',
  });
});

test('Размеры кадра во время записи не скрывают отказ и не мешают повторной записи', async () => {
  let fail!: () => void;
  vi.mocked(save).mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = () => reject(Error('Нет места'));
    }),
  );
  const writing = session.flush();
  await Promise.resolve();
  const current = session.useSession.getState().project!.frames[0]!;
  session.updateFrame({ ...current, width: 22 });
  fail();
  await writing;
  expect(session.useSession.getState().status).toBe('Ошибка сохранения');
  await session.flush();
  expect(save).toHaveBeenCalledTimes(2);
});
