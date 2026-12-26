import { diagnostic, t, language, setLanguage } from '../language';
import { ToolIcon } from './ToolIcon';
import { allowShortcut } from './shortcuts';
import { appError } from '../core/model/errors';
import { Exchange } from './Exchange';
import { Storage } from './Storage';
import { Contact, Help } from './Help';
import { Slider } from './Slider';
import { Segmentation } from './Segmentation';
import { Objects } from './Objects';
import { useEditor, choose, editorUndo, editorKey, tools, type Tool } from '../store/editor';
import { toggleMode } from '../store/session';
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, useMemo } from 'react';
import { Viewer } from '../canvas/Viewer';
import type { Frame, Project } from '../core/model/types';
import type { Stretch } from '../core/model/stretch';
import { dropped, folder, selected, type Source } from '../storage/files';
import { flush, openSource, updateFrame, useSession } from '../store/session';
import { Classes } from './Classes';
import './styles.css';

const statuses = { unannotated: 'Не размечено', inProgress: 'В работе', done: 'Готово' };
const filters = {
  brightness: 'Яркость',
  contrast: 'Контраст',
  gamma: 'Гамма',
  saturate: 'Насыщенность',
};
const defaults = { brightness: 100, contrast: 100, gamma: 1, saturate: 100 };
const initial: Stretch = { mode: 'auto', level: 32768, window: 65535 };
function Workspace({
  source,
  project,
  index,
}: {
  source: Source;
  project: Project;
  index: number;
}) {
  const frame = project.frames[index]!;
  const tool = useEditor((state) => state.tool);
  const size = useEditor((state) => state.size);
  const shape = useEditor((state) => state.shape);
  const selected = useEditor((state) => state.selected);
  useEffect(() => {
    if (selected.some((id) => !frame.annotations.some((item) => item.id === id)))
      useEditor.setState({
        selected: selected.filter((id) => frame.annotations.some((item) => item.id === id)),
      });
  }, [selected, frame]);
  const [cross, setCross] = useState(false);
  useEffect(() => {
    useEditor.setState({ points: [], selected: [] });
  }, []);
  useEffect(() => {
    if (selected.length || ['B', 'N', 'E', 'cut', 'W', 'G'].includes(tool)) setTab('Объекты');
  }, [selected, tool]);
  const [tab, setTab] = useState('Классы');
  const [depth, setDepth] = useState(8);
  const [settings, setSettings] = useState(defaults),
    [stretch, setStretch] = useState(initial);
  const [query, setQuery] = useState(''),
    [status, setStatus] = useState('');
  const strip = useRef<HTMLDivElement>(null);
  const { brightness, contrast, gamma, saturate } = settings;
  const visible = useMemo(
    () =>
      project.frames.filter(
        (item) =>
          (!status || item.status === status) &&
          item.fileName.toLowerCase().includes(query.toLowerCase()),
      ),
    [project.frames, status, query],
  );
  const [offset, setOffset] = useState(0);
  const stride = 176; // Ширина кнопки и промежуток в .strip.
  const start = Math.max(0, Math.min(offset - 8, visible.length - 48));
  const end = Math.min(visible.length, start + 48);
  function go(next: number) {
    const target = visible[next];
    if (!target || target === frame || useSession.getState().busy) return;
    setDepth(8);
    setStretch(initial);
    useEditor.setState({ points: [], selected: [] });
    useSession.setState({ index: project.frames.indexOf(target) });
  }
  const position = visible.indexOf(frame);
  useEffect(() => {
    const list = strip.current;
    if (!list || position < 0) return;
    const left = position * stride;
    if (left < list.scrollLeft || left + 168 > list.scrollLeft + list.clientWidth)
      list.scrollLeft = Math.max(0, left - list.clientWidth / 2 + 84);
    setOffset(Math.floor(list.scrollLeft / stride));
  }, [position, index]);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!allowShortcut(event) || event.altKey) return;
      editorKey(event);
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.code === 'KeyF') go(position + 1);
      if (event.code === 'KeyD') go(position - 1);
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return (
    <>
      <div className="bar">
        <button title={t('Отменить (Ctrl+Z)')} onClick={() => editorUndo(false)}>
          ↶
        </button>
        <button title={t('Повторить (Ctrl+Shift+Z)')} onClick={() => editorUndo(true)}>
          ↷
        </button>
        <button title={t('Переключить режим (M)')} onClick={toggleMode}>
          {project.mode === 'instance' ? t('Экземпляры') : t('Карта классов')}
        </button>
        {(tool === 'B' || tool === 'E') && (
          <>
            <select
              aria-label={t('Форма кисти')}
              value={shape}
              onChange={(e) =>
                useEditor.setState({ shape: e.target.value === 'circle' ? 'circle' : 'square' })
              }
            >
              <option value="circle">{t('Круг')}</option>
              <option value="square">{t('Квадрат')}</option>
            </select>
            <Slider
              compact
              label={t('Размер кисти')}
              unit={t('пикс.')}
              min={1}
              max={512}
              value={size}
              onChange={(size) => useEditor.setState({ size })}
            />
          </>
        )}

        <button
          disabled={position < 1}
          onClick={() => go(position - 1)}
          title={t('Предыдущий кадр (D)')}
        >
          ‹
        </button>
        <b>
          {index + 1} / {project.frames.length}
        </b>
        <button
          disabled={position + 1 >= visible.length}
          onClick={() => go(position + 1)}
          title={t('Следующий кадр (F)')}
        >
          ›
        </button>
        <strong className="grow">
          {frame.fileName}
          {frame.pageIndex !== undefined && ' ' + t('· Страница') + ' ' + (frame.pageIndex + 1)}
        </strong>
        <select
          aria-label={t('Статус кадра')}
          value={frame.status}
          onChange={(event) =>
            updateFrame({ ...frame, status: event.target.value as Frame['status'] })
          }
        >
          {Object.entries(statuses).map(([key, label]) => (
            <option key={key} value={key}>
              {t(label)}
            </option>
          ))}
        </select>
      </div>
      <div className="workspace">
        <nav>
          {(Object.keys(tools) as Tool[]).map((key) => (
            <button
              key={key}
              className={tool === key ? 'active' : ''}
              title={
                t(tools[key]) +
                (key === 'cut' ? ' ' + t('· Enter — завершить') : ' (' + key + ')') +
                (key === 'B' || key === 'E' ? ' ' + t('· Ctrl + колесо или [ ] — размер') : '')
              }
              aria-label={t(tools[key])}
              aria-pressed={tool === key}
              onClick={() => choose(key)}
            >
              <ToolIcon tool={key} />
            </button>
          ))}
          <button
            aria-label={t('Перекрестие')}
            aria-pressed={cross}
            title={t('Показать или скрыть перекрестие под курсором')}
            className={cross ? 'active' : ''}
            onClick={() => setCross(!cross)}
          >
            <ToolIcon tool="cross" />
          </button>
        </nav>
        <Viewer
          key={frame.id}
          file={source.files.get(frame.fileName)!}
          frame={frame}
          hand={tool === 'H'}
          cross={cross}
          gamma={gamma}
          filter={`brightness(${brightness}%) contrast(${contrast}%) saturate(${saturate}%)`}
          stretch={stretch}
          project={project}
          onSize={(width, height, highDepth) => {
            setDepth(highDepth);
            if (highDepth >= 16 && tool !== 'W' && tool !== 'G') setTab('Изображение');
            if (width !== frame.width || height !== frame.height)
              updateFrame({ ...frame, width, height });
          }}
        />
        <aside>
          <div className="tabs">
            {['Объекты', 'Классы', 'Изображение'].map((name) => (
              <button
                key={name}
                className={tab === name ? 'active' : ''}
                onClick={() => setTab(name)}
              >
                {t(name)}
              </button>
            ))}
          </div>
          {tab === 'Объекты' && <Segmentation />}
          {tab === 'Объекты' && <Objects frame={frame} template={project.classTemplate} />}
          {tab === 'Классы' && <Classes template={project.classTemplate} />}
          {tab === 'Изображение' && (
            <>
              {depth >= 16 && (
                <>
                  <h3>
                    TIFF · {depth} {t('бит')}
                  </h3>
                  {depth === 32 && (
                    <small>{t('Окно и уровень в шкале 0–65535 от минимума до максимума.')}</small>
                  )}
                  <select
                    value={stretch.mode}
                    onChange={(event) =>
                      setStretch({ ...stretch, mode: event.target.value as Stretch['mode'] })
                    }
                  >
                    <option value="auto">{t('Авто · 2–98%')}</option>
                    <option value="range">{t('Минимум — максимум')}</option>
                    <option value="manual">{t('Окно и уровень')}</option>
                  </select>
                  {stretch.mode === 'manual' &&
                    (['window', 'level'] as const).map((key) => (
                      <Slider
                        key={key}
                        label={key === 'window' ? t('Ширина окна') : t('Уровень')}
                        min={key === 'window' ? 1 : 0}
                        max={65535}
                        value={stretch[key]}
                        onChange={(value) => setStretch({ ...stretch, [key]: value })}
                      />
                    ))}
                </>
              )}
              <h3>{t('Отображение')}</h3>
              {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => (
                <Slider
                  key={key}
                  label={t(filters[key])}
                  unit={key === 'gamma' ? '' : '%'}
                  min={key === 'gamma' ? 0.1 : 0}
                  max={key === 'gamma' ? 4 : 250}
                  step={key === 'gamma' ? 0.01 : 1}
                  value={settings[key]}
                  onChange={(value) => setSettings({ ...settings, [key]: value })}
                />
              ))}
              <button
                onClick={() => {
                  setSettings(defaults);
                  setStretch(initial);
                }}
              >
                {t('Сбросить настройки')}
              </button>
            </>
          )}
        </aside>
      </div>
      <div className="film">
        <div>
          <input
            placeholder={t('Поиск кадра')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <select
            aria-label={t('Фильтр кадров')}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">{t('Все статусы')}</option>
            {Object.entries(statuses).map(([key, label]) => (
              <option key={key} value={key}>
                {t(label)}
              </option>
            ))}
          </select>
        </div>
        <div
          className="strip"
          ref={strip}
          onScroll={(event) => setOffset(Math.floor(event.currentTarget.scrollLeft / stride))}
        >
          {start > 0 && <span aria-hidden style={{ flex: '0 0 ' + (start * stride - 8) + 'px' }} />}
          {visible.slice(start, end).map((item, i) => (
            <button
              key={item.id}
              className={item === frame ? 'active' : ''}
              onClick={() => go(start + i)}
              title={item.fileName}
            >
              <strong>
                {item.pageIndex !== undefined ? t('Стр.') + ' ' + (item.pageIndex + 1) + ' · ' : ''}
                {item.fileName}
              </strong>
              <small>
                <span className={'dot ' + item.status} />
                {t(statuses[item.status])} · {item.annotations.length}
              </small>
            </button>
          ))}
          {end < visible.length && (
            <span
              aria-hidden
              style={{ flex: '0 0 ' + ((visible.length - end) * stride - 8) + 'px' }}
            />
          )}
          {!visible.length && t('Нет подходящих кадров')}
        </div>
      </div>
    </>
  );
}

async function prepareOffline() {
  if (!('serviceWorker' in navigator))
    return 'Для работы офлайн откройте сайт через HTTPS в Chrome.';
  try {
    const registration = await navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js');
    const worker = registration.installing;
    if (!registration.active && worker) {
      await new Promise<void>((resolve, reject) => {
        function check() {
          if (worker?.state === 'redundant') reject();
          if (worker?.state === 'activated') resolve();
        }
        worker?.addEventListener('statechange', check);
        check();
      });
    }
    await navigator.serviceWorker.ready;
    return 'Приложение готово к работе офлайн';
  } catch {
    return 'Не удалось подготовить офлайн-режим. Проверьте подключение и свободное место, затем обновите страницу.';
  }
}

function App() {
  const [locale, setLocale] = useState(language);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = t('Разметка изображений');
  }, [locale]);

  const languageButton = (
    <button
      title={locale === 'ru' ? 'Switch to English' : 'Переключить на русский'}
      onClick={() => {
        const next = locale === 'ru' ? 'en' : 'ru';
        setLanguage(next);
        setLocale(next);
      }}
    >
      {locale === 'ru' ? 'EN' : 'RU'}
    </button>
  );
  const [offline, setOffline] = useState('Подготовка к работе офлайн…');
  useEffect(() => {
    if (import.meta.env.PROD) void prepareOffline().then(setOffline);
  }, []);
  const source = useSession((state) => state.source);
  const project = useSession((state) => state.project);
  const index = useSession((state) => state.index);
  const error = useSession((state) => state.error);
  const status = useSession((state) => state.status);
  const browserStorage = useSession((state) => state.browserStorage);
  const busy = useSession((state) => state.busy);
  const session = useSession((state) => state.session);
  const input = useRef<HTMLInputElement>(null);
  const [light, setLight] = useState(true);
  function open() {
    const picker = window.showDirectoryPicker;
    if (!picker) {
      input.current?.click();
      return;
    }
    void openSource(async () => folder(await picker.call(window, { mode: 'readwrite' })));
  }
  return (
    <main
      className={light ? 'light' : ''}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        if (event.dataTransfer.types.includes('text/object-id')) return;
        if (!document.querySelector('dialog[open]'))
          void openSource(() => dropped(event.dataTransfer));
      }}
    >
      <header>
        <b className="brand">
          <img src={import.meta.env.BASE_URL + 'icon-192.png'} width="28" height="28" alt="" />
          {t('Разметка')}
        </b>
        {languageButton}
        <button className="primary" onClick={open}>
          {t('Открыть папку')}
        </button>
        <button title={t('Сохранение в браузер')} onClick={() => input.current?.click()}>
          {t('Только чтение')}
        </button>
        <input
          hidden
          ref={input}
          type="file"
          multiple
          {...{ webkitdirectory: '' }}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length) void openSource(async () => selected(files));
            event.target.value = '';
          }}
        />
        <strong className="grow">{source?.demo ? t(source.name) : source?.name}</strong>
        <Exchange />
        <Storage />
        <Help languageButton={languageButton} />
        {source && !source.demo && (
          <button onClick={() => void openSource(() => 'demo')}>{t('Открыть демо-пример')}</button>
        )}
        <button
          disabled={!project || source?.demo}
          onClick={() => void flush(true)}
          className="saveStatus"
          title={t(status) + (' ' + t('· Сохранить сейчас'))}
        >
          {t(status)}
        </button>
        <button onClick={() => setLight(!light)}>
          {light ? t('Тёмная тема') : t('Светлая тема')}
        </button>
      </header>
      {browserStorage && (
        <div className="notice">
          {t('Копия хранится в браузере. Для записи на диск откройте папку с правом записи.')}
        </div>
      )}
      {error && (
        <div role="alert">
          {diagnostic(error)}{' '}
          <button onClick={() => useSession.setState({ error: '' })}>{t('Закрыть')}</button>
        </div>
      )}
      {busy && <div className="busy">{t('Открываем проект…')}</div>}
      {source && project ? (
        <Workspace key={session} source={source} project={project} index={index} />
      ) : (
        <section className="landing">
          <div className="drop">
            <img
              className="mark"
              src={import.meta.env.BASE_URL + 'icon-192.png'}
              width="64"
              height="64"
              alt=""
            />
            <h1>{t('Разметка изображений')}</h1>
            <p>{t('Перетащите папку или изображения сюда')}</p>
            <small>{t('JPEG · PNG · WebP · BMP · TIFF 8/16/32 бит')}</small>
            <div className="row">
              <button className="primary" onClick={open}>
                {t('Открыть папку')}
              </button>
              <button onClick={() => void openSource(() => 'demo')}>
                {t('Открыть демо-пример')}
              </button>
            </div>
            <small>{t('Файлы остаются на вашем устройстве')}</small>
            {import.meta.env.PROD && <p role="status">{t(offline)}</p>}
          </div>
        </section>
      )}
      <Contact />
    </main>
  );
}
const root = document.getElementById('root');
if (!root) throw appError('editor', 'Не найден корневой элемент приложения.');
createRoot(root).render(<App />);
