import { t, language } from '../language';
import { isAppError } from '../core/model/errors';
import { useRef, useState } from 'react';
import { flush, savedCopyRemoved, useSession } from '../store/session';
import { projectFile } from '../storage/files';
import {
  inventory,
  forgetFolder,
  rememberFolder,
  removeSave,
  removable,
  type Saved,
  type Inventory,
} from '../storage/saves';

function size(bytes: number) {
  const units = [t('Б'), t('КиБ'), t('МиБ'), t('ГиБ')];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return bytes.toLocaleString(language, { maximumFractionDigits: 2 }) + ' ' + units[index];
}
function total(items: Saved[]) {
  let bytes = 0;
  for (const item of items) bytes += item.bytes;
  return size(bytes);
}
const tabs = ['Все', 'В браузере', 'В папках'] as const;
export function Storage() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Inventory>({ items: [], unavailable: [], warnings: [] });
  const [tab, setTab] = useState<(typeof tabs)[number]>('Все');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const source = useSession((state) => state.source);
  const browser = data.items.filter((item) => item.kind === 'browser');
  const disk = data.items.filter((item) => item.kind !== 'browser');
  const list = tab === 'Все' ? data.items : tab === 'В браузере' ? browser : disk;
  const visible = list.filter((item) =>
    item.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const deletable = list.filter(removable);
  const hasFolders =
    disk.some((item) => item.kind === 'disk' && item.folder.id) ||
    data.unavailable.some((folder) => folder.id);
  function forgetAll() {
    if (
      !confirm(
        t(
          'Забыть все подключённые папки в этом браузере? Файлы проектов и копии разметки останутся на месте.',
        ),
      )
    )
      return;
    void refresh(async () => {
      await forgetFolder();
      return t('Список папок очищен. Открытая папка видна до смены проекта.');
    });
  }

  async function refresh(action?: () => Promise<string>) {
    setBusy(true);
    setMessage('');
    try {
      if (action) setMessage(await action());
      else await flush();
      setData(await inventory(source));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setMessage(
        isAppError(error)
          ? t(error.message)
          : t('Не удалось получить доступ. Проверьте разрешения папки.'),
      );
    } finally {
      setBusy(false);
    }
  }
  async function attach() {
    const handle = await window.showDirectoryPicker!({ mode: 'readwrite' });
    try {
      await handle.getFileHandle(projectFile);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError')
        return t('В выбранной папке нет файла проекта.');
      throw error;
    }
    await rememberFolder(handle);
    setQuery('');
    setTab('В папках');
    return t('Папка подключена.');
  }
  function remove(items: Saved[]) {
    const files = items.filter((item) => item.kind === 'disk').length;
    const current = items.some((item) => item.active);
    const title =
      items.length === 1
        ? t('Удалить сохранение «') + items[0]!.name + t('»?')
        : t('Удалить доступные сохранения в разделе «') + t(tab) + t('»?');
    if (
      !confirm(
        [
          title,
          t('Копий в браузере —') +
            ' ' +
            (items.length - files) +
            (t(', файлов на диске —') + ' ') +
            files +
            (t('. Всего') + ' ') +
            total(items) +
            '.',
          files ? t('Будут удалены файлы') + ' ' + projectFile + '.' : '',
          current
            ? t(
                'Открытый проект останется в памяти. Следующее изменение снова запустит автосохранение.',
              )
            : '',
          t('Изображения сохранятся. Отменить удаление через Ctrl + Z нельзя.'),
        ]
          .filter(Boolean)
          .join('\n'),
      )
    )
      return;
    void refresh(async () => {
      await flush();
      const errors: string[] = [];
      let count = 0;
      for (const item of items) {
        try {
          await removeSave(item);
          count++;
          if (item.active) savedCopyRemoved(item.kind === 'browser');
        } catch (error) {
          errors.push(
            item.name +
              ' — ' +
              (isAppError(error) ? t(error.message) : t('проверьте доступ к папке.')),
          );
        }
      }
      return [t('Удалено сохранений —') + ' ' + count + '.', ...errors].join(' ');
    });
  }
  return (
    <>
      <button
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          setQuery('');
          setTab('Все');
          void refresh();
        }}
      >
        {t('Хранилище')}
      </button>
      <dialog
        onClose={() => setData({ items: [], unavailable: [], warnings: [] })}
        className="help storage"
        aria-labelledby="storage-title"
        ref={dialog}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <div className="helpHeading">
          <h2 id="storage-title">{t('Кэш и сохранения')}</h2>
          <button disabled={busy} onClick={() => dialog.current?.close()}>
            {t('Закрыть')}
          </button>
        </div>
        <div className="helpBody">
          <div className="storageTools">
            {tabs.map((name) => (
              <button
                key={name}
                aria-pressed={tab === name}
                className={tab === name ? 'active' : ''}
                onClick={() => setTab(name)}
              >
                {t(name)}
              </button>
            ))}
            <input
              type="search"
              aria-label={t('Поиск по папкам')}
              placeholder={t('Поиск по папкам')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button disabled={busy} onClick={() => void refresh()}>
              {t('Обновить')}
            </button>
          </div>
          <p>
            <b>
              {t('Всего —')} {total(data.items)}
            </b>{' '}
            {t('· В браузере (IndexedDB) —')} {browser.length} · {total(browser)}
            {t('. В папках —')} {disk.length} · {total(disk)}.
          </p>
          <small>
            {t(
              'Размеры указаны для данных разметки без исходных изображений. После записи на диск браузер запоминает папку. Видны только сохранения этого сайта и подключённых папок. Для старых папок или обновления доступа выберите «Подключить папку».',
            )}
          </small>
          {list.length > deletable.length && (
            <p>
              {t('Копии только для чтения и нераспознанные файлы на диске исключены из удаления.')}
            </p>
          )}
          <div role="status">{busy ? t('Проверяем хранилище…') : t(message)}</div>
          {data.warnings.map((text) => (
            <p key={text}>{t(text)}</p>
          ))}
          {tab !== 'В браузере' &&
            data.unavailable.map(({ id, handle }) => (
              <div className="row" key={id}>
                <span>
                  {handle.name} {t('· Нет доступа к файлу')}
                </span>
                {!!id && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void refresh(async () => {
                        await forgetFolder(id);
                        return t('Папка убрана из списка. Файлы на диске сохранены.');
                      })
                    }
                  >
                    {t('Забыть папку')}
                  </button>
                )}
              </div>
            ))}
          {!visible.length && !busy && (
            <p>{query ? t('По запросу ничего не найдено.') : t('Нет доступных сохранений.')}</p>
          )}
          {visible.map((item, index) => (
            <article key={index}>
              <div>
                <h3>
                  {item.name} {item.active && t('· текущая папка')}
                </h3>
                <div>
                  {item.kind === 'browser'
                    ? t('Браузер · IndexedDB')
                    : item.kind === 'readonly'
                      ? t('Файл · только чтение')
                      : t('Файл на диске')}{' '}
                  ·{' '}
                  {item.date ? new Date(item.date).toLocaleString(language) : t('Дата неизвестна')}
                </div>
                <small>
                  {item.valid
                    ? t('Готово кадров —') +
                      ' ' +
                      item.done +
                      (' ' + t('из') + ' ') +
                      item.frames +
                      (' ' + t('· Объектов —') + ' ') +
                      item.objects +
                      (' ' + t('· Классов —') + ' ') +
                      item.classes
                    : t('Не удалось прочитать данные проекта')}
                </small>
              </div>
              <b title={item.bytes + (' ' + t('Б'))}>{size(item.bytes)}</b>
              <button
                className="danger"
                disabled={busy || !removable(item)}
                onClick={() => remove([item])}
              >
                {t('Удалить')}
              </button>
            </article>
          ))}
        </div>
        <div className="helpFooter">
          {window.showDirectoryPicker && (
            <button disabled={busy} onClick={() => void refresh(attach)}>
              {t('Подключить папку')}
            </button>
          )}
          {hasFolders && (
            <button disabled={busy} onClick={forgetAll}>
              {t('Забыть все папки')}
            </button>
          )}
          <button
            className="danger"
            disabled={busy || !deletable.length || !!query}
            title={
              query
                ? t('Сначала очистите поиск')
                : t('Удалить доступные сохранения выбранного раздела')
            }
            onClick={() => remove(deletable)}
          >
            {tab === 'Все'
              ? t('Удалить всё')
              : tab === 'В браузере'
                ? t('Очистить кэш')
                : t('Удалить файлы проектов')}{' '}
            ({deletable.length})
          </button>
        </div>
      </dialog>
    </>
  );
}
