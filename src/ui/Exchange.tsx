import { diagnostic, t, language } from '../language';
import { measureMappedFrames } from '../storage/imageSize';
import { appError, isAppError } from '../core/model/errors';
import { useEffect, useRef, useState } from 'react';
import { frameName } from '../core/codecs/common';
import type { Options, Format } from '../core/codecs/archive';
import { suggestMapping, mergeImport, type Mapping } from '../core/codecs/mapping';
import type { ExchangeReply, ExchangeJob } from '../workers/exchange';
import { applyImport, openArchive, useSession } from '../store/session';
import { select, choose } from '../store/editor';

const formats = {
  project: 'Полный проект с изображениями',
  coco: 'COCO JSON',
  id: 'PNG · ID класса',
  rgb: 'PNG · RGB-палитра',
  yolo: 'YOLO Segmentation',
};
type Preview = Extract<ExchangeReply, { kind: 'preview' }>;
const pageSize = 20;
export function Exchange() {
  const project = useSession((state) => state.project);
  const source = useSession((state) => state.source);
  const busy = useSession((state) => state.busy);
  const dialog = useRef<HTMLDialogElement>(null);
  const channel = useRef<MessagePort | null>(null);
  const applying = useRef<AbortController | null>(null);
  const worker = useRef<Worker | null>(null);
  useEffect(
    () => () => {
      applying.current?.abort();
      channel.current?.close();
      channel.current = null;
      worker.current?.terminate();
      worker.current = null;
    },
    [],
  );
  const [importing, setImporting] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const [options, setOptions] = useState<Options>({
    format: 'project',
    coco: 'auto',
    compressed: true,
    holes: 'cancel',
  });
  const [warning, setWarning] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [mapping, setMapping] = useState<Mapping>({ frames: [], classes: [] });
  const [mode, setMode] = useState<'open' | 'add' | 'replace'>('add');
  const [editing, setEditing] = useState('');
  const [classStart, setClassStart] = useState(0);
  const [page, setPage] = useState(0);
  function open(read: boolean) {
    applying.current?.abort();
    setImporting(read);
    setError('');
    setWarning(false);
    setOptions({ ...options, holes: 'cancel' });
    dialog.current?.showModal();
  }
  function stop() {
    applying.current?.abort();
    channel.current?.close();
    channel.current = null;
    worker.current?.terminate();
    worker.current = null;
    setProcessing(false);
  }
  function run(job: ExchangeJob) {
    setError('');
    applying.current?.abort();
    channel.current?.close();
    channel.current = null;
    worker.current?.terminate();
    setProcessing(true);
    setPreview(undefined);
    setPage(0);
    setClassStart(0);
    setEditing('');
    const task = new Worker(new URL('../workers/exchange.ts', import.meta.url), { type: 'module' });
    worker.current = task;
    task.onerror = task.onmessageerror = () => {
      if (task !== worker.current) return;
      stop();
      setError(t('Не удалось запустить обработчик разметки.'));
    };
    task.onmessage = ({ data }: MessageEvent<ExchangeReply>) => {
      if (task !== worker.current) return;
      stop();
      if (data.kind === 'error') {
        setError(data.message);
        return;
      }
      if (data.kind === 'holes') {
        setWarning(true);
        return;
      }
      if (data.kind === 'zip') {
        const url = URL.createObjectURL(data.blob);
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = (project?.name ?? t('Разметка')) + '-' + options.format + '.zip';
          link.click();
          dialog.current?.close();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        }
        return;
      }
      const hasImages = data.incoming.format === 'project';
      if (!hasImages && !project) {
        setError(
          t(
            'Сначала откройте папку исходных изображений. Без неё можно открыть только полный ZIP проекта.',
          ),
        );
        return;
      }
      setPreview(data);
      if (project) setMapping(suggestMapping(data.incoming, project));
      setMode(hasImages ? 'open' : 'add');
    };
    try {
      if (job.kind === 'export') {
        const { port1, port2 } = new MessageChannel();
        channel.current = port1;
        port1.onmessage = ({ data }: MessageEvent<number>) => {
          if (task !== worker.current) return;
          try {
            port1.postMessage(job.project.frames[data]!.annotations);
          } catch {
            stop();
            setError(t('Не удалось передать разметку кадра.'));
          }
        };
        const frames = job.project.frames.map((frame) => ({ ...frame, annotations: [] }));
        task.postMessage({ ...job, project: { ...job.project, frames }, port: port2 }, [port2]);
      } else task.postMessage(job);
    } catch {
      stop();
      setError(t('Не удалось передать данные обработчику разметки.'));
    }
  }
  function pick(files: File[]) {
    if (!files.length) return;
    run({ kind: 'import', files });
  }
  async function apply() {
    if (!preview || processing || busy) return;
    setProcessing(true);
    const { incoming, images } = preview;
    const controller = new AbortController();
    applying.current = controller;
    setError('');
    try {
      if (mode === 'open') {
        const archive = incoming.project;
        if (!(await openArchive({ name: archive.name + ' (ZIP)', files: images }, archive))) return;
      } else if (project && source) {
        const frames = await measureMappedFrames(
          project.frames,
          mapping.frames,
          source.files,
          controller.signal,
        );
        if (controller.signal.aborted || !dialog.current?.open) return;
        if (useSession.getState().project !== project)
          throw appError(
            'format',
            t('Проект изменился. Проверьте сопоставление и повторите импорт.'),
          );
        const target = { ...project, frames };
        const next = mergeImport(incoming, target, mapping, mode === 'add');
        if (
          mode === 'replace' &&
          !confirm(
            t(
              'Заменить разметку сопоставленных кадров? Это изменит текущий проект. Действие можно отменить через Ctrl + Z.',
            ),
          )
        )
          return;
        applyImport(next);
      }
      choose('V');
      select('');
      dialog.current?.close();
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(isAppError(reason) ? reason.message : t('Не удалось применить разметку.'));
    } finally {
      if (!controller.signal.aborted) {
        applying.current = null;
        setProcessing(false);
      }
    }
  }
  const incoming = preview?.incoming;
  const frames = incoming?.project.frames ?? [];
  const count = mapping.frames.filter((index) => index >= 0).length;
  const start = page * pageSize;
  return (
    <>
      <button disabled={busy} onClick={() => open(true)}>
        {t('Импорт')}
      </button>
      <button disabled={!project || busy} onClick={() => open(false)}>
        {t('Экспорт')}
      </button>
      <dialog
        ref={dialog}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        className="help exchange"
        aria-labelledby="exchange-title"
        onClose={() => {
          stop();
          setPreview(undefined);
          setMapping({ frames: [], classes: [] });
        }}
      >
        <div className="helpHeading">
          <h2 id="exchange-title">
            {importing ? t('Импортировать разметку') : t('Экспортировать разметку')}
          </h2>
          <button disabled={busy} onClick={() => dialog.current?.close()}>
            {t('Отмена')}
          </button>
        </div>
        <div className="helpBody">
          {!importing && options.format === 'yolo' && (
            <p>
              {t(
                'В data.yaml обучение и проверка используют одни изображения. Разделите выборки перед обучением.',
              )}
            </p>
          )}
          {processing ? (
            <>
              <progress />
              <p>{importing ? t('Проверяем файлы и размеры кадров…') : t('Готовим архив…')}</p>
            </>
          ) : importing ? (
            <>
              <p>
                {t(
                  'Выберите ZIP, COCO JSON, маски PNG с палитрой или файлы YOLO вместе с data.yaml. Для восстановления всего проекта выберите его ZIP.',
                )}
              </p>
              <div className="row">
                <label className="button">
                  {t('Выбрать файлы')}
                  <input
                    hidden
                    type="file"
                    multiple
                    accept=".zip,.json,.png,.txt,.yaml,.yml"
                    onChange={(event) => {
                      pick(Array.from(event.target.files ?? []));
                      event.target.value = '';
                    }}
                  />
                </label>
                <label className="button">
                  {t('Выбрать папку')}
                  <input
                    hidden
                    type="file"
                    multiple
                    {...{ webkitdirectory: '' }}
                    onChange={(event) => {
                      pick(
                        Array.from(event.target.files ?? []).filter((f) =>
                          /\.(png|json|txt|ya?ml)$/i.test(f.name),
                        ),
                      );
                      event.target.value = '';
                    }}
                  />
                </label>
              </div>
              {incoming && (
                <>
                  <h3>{t(formats[incoming.format])}</h3>
                  <p>
                    {t('Кадров —')} {frames.length} {t('· Классов —')}{' '}
                    {incoming.project.classTemplate.classes.length} {t('· Объектов —')}{' '}
                    {frames.reduce((n, f) => n + f.annotations.length, 0)}
                  </p>
                  <label>
                    {t('Действие')}{' '}
                    <select
                      value={mode}
                      onChange={(event) => {
                        setMode(event.target.value as typeof mode);
                        setError('');
                      }}
                    >
                      {incoming.format === 'project' && (
                        <option value="open">{t('Открыть отдельным проектом')}</option>
                      )}
                      {project && (
                        <>
                          <option value="add">{t('Добавить к текущей разметке')}</option>
                          <option value="replace">{t('Заменить разметку выбранных кадров')}</option>
                        </>
                      )}
                    </select>
                  </label>
                  {mode === 'open' ? (
                    <p>
                      {t(
                        'Изображения, классы, атрибуты и статусы будут восстановлены из архива. Изменения сохранятся в браузере.',
                      )}
                    </p>
                  ) : (
                    project && (
                      <>
                        <h3>{t('Сопоставление классов')}</h3>
                        {incoming.project.classTemplate.classes.length > pageSize && (
                          <div className="row">
                            <button
                              disabled={!classStart}
                              onClick={() => setClassStart(classStart - pageSize)}
                            >
                              {t('Назад')}
                            </button>
                            {classStart / pageSize + 1} /{' '}
                            {Math.ceil(incoming.project.classTemplate.classes.length / pageSize)}
                            <button
                              disabled={
                                classStart + pageSize >=
                                incoming.project.classTemplate.classes.length
                              }
                              onClick={() => setClassStart(classStart + pageSize)}
                            >
                              {t('Далее')}
                            </button>
                          </div>
                        )}
                        {incoming.project.classTemplate.classes
                          .slice(classStart, classStart + pageSize)
                          .map((label, offset) => {
                            const i = classStart + offset;
                            return (
                              <label className="match" key={label.id}>
                                <span>
                                  <i className="dot" style={{ background: label.color }} />
                                  {incoming.format === 'yolo' ? '№ ' + i : 'ID ' + label.id} ·{' '}
                                  {label.name} · {label.color}
                                </span>
                                <select
                                  onFocus={() => setEditing('class' + i)}
                                  onBlur={() => setEditing('')}
                                  value={mapping.classes[i]}
                                  onChange={(event) => {
                                    const classes = mapping.classes.slice();
                                    classes[i] = +event.target.value;
                                    setMapping({ ...mapping, classes });
                                  }}
                                >
                                  {mapping.classes[i] === -2 && (
                                    <option disabled value="-2">
                                      {t('Уточните соответствие')}
                                    </option>
                                  )}
                                  <option disabled={project.classTemplate.locked} value="-1">
                                    {project.classTemplate.locked
                                      ? t('Выберите класс')
                                      : t('Создать класс')}
                                  </option>
                                  <option value="0">{t('Пропустить')}</option>
                                  {(editing === 'class' + i ||
                                  project.classTemplate.classes.length <= 100
                                    ? project.classTemplate.classes
                                    : project.classTemplate.classes.filter(
                                        (c) => c.id === mapping.classes[i],
                                      )
                                  ).map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.id} · {c.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            );
                          })}
                        <h3>
                          {t('Сопоставлено кадров —')} {count} {t('из')} {frames.length}
                        </h3>
                        {count !== frames.length && (
                          <p>{t('Кадры без соответствия будут пропущены.')}</p>
                        )}
                        {frames.slice(start, start + pageSize).map((frame, offset) => {
                          const i = start + offset;
                          return (
                            <label className="match" key={i}>
                              <span>
                                {frameName(frame)}{' '}
                                {frame.width > 1 && '· ' + frame.width + ' × ' + frame.height}
                              </span>
                              <select
                                onFocus={() => setEditing('frame' + i)}
                                onBlur={() => setEditing('')}
                                value={mapping.frames[i]}
                                onChange={(event) => {
                                  const frames = mapping.frames.slice();
                                  frames[i] = +event.target.value;
                                  setMapping({ ...mapping, frames });
                                }}
                              >
                                <option value="-1">{t('Пропустить')}</option>
                                {(editing === 'frame' + i || project.frames.length <= 100
                                  ? Array.from(project.frames.keys())
                                  : [mapping.frames[i] ?? -1]
                                ).map((index) => {
                                  const f = project.frames[index];
                                  if (!f) return null;
                                  return (
                                    <option key={f.id} value={index}>
                                      {frameName(f)}
                                      {f.width ? ' · ' + f.width + ' × ' + f.height : ''}
                                    </option>
                                  );
                                })}
                              </select>
                            </label>
                          );
                        })}
                        {frames.length > pageSize && (
                          <div className="row">
                            <button disabled={!page} onClick={() => setPage(page - 1)}>
                              {t('Назад')}
                            </button>
                            {page + 1} / {Math.ceil(frames.length / pageSize)}
                            <button
                              disabled={start + pageSize >= frames.length}
                              onClick={() => setPage(page + 1)}
                            >
                              {t('Далее')}
                            </button>
                          </div>
                        )}
                      </>
                    )
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <label>
                {t('Формат')}{' '}
                <select
                  value={options.format}
                  onChange={(event) => {
                    setWarning(false);
                    setError('');
                    setOptions({
                      ...options,
                      format: event.target.value as Format,
                      holes: 'cancel',
                    });
                  }}
                >
                  {Object.entries(formats).map(([id, name]) => (
                    <option key={id} value={id}>
                      {t(name)}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {t('Все кадры и классы проекта будут записаны в ZIP с инструкцией README.txt.')}
              </p>
              {options.format === 'coco' && (
                <>
                  <label>
                    {t('Представление')}{' '}
                    <select
                      value={options.coco}
                      onChange={(event) =>
                        setOptions({ ...options, coco: event.target.value as Options['coco'] })
                      }
                    >
                      <option value="auto">{t('Авто')}</option>
                      <option value="polygons">{t('Полигоны')}</option>
                      <option value="rle">RLE</option>
                    </select>
                  </label>
                  {options.coco !== 'polygons' ? (
                    <label>
                      <input
                        type="checkbox"
                        checked={options.compressed}
                        onChange={(event) =>
                          setOptions({ ...options, compressed: event.target.checked })
                        }
                      />{' '}
                      {t('Сжимать RLE в строку COCO')}
                    </label>
                  ) : (
                    <p>
                      {t(
                        'Для отверстий используются перемычки. Чтобы сохранить их в других программах, выберите «Авто».',
                      )}
                    </p>
                  )}
                </>
              )}
              {(options.format === 'id' || options.format === 'rgb') && (
                <p>
                  {t(
                    'При перекрытиях остаётся верхний класс. Объекты одного класса объединятся. Для сохранения отдельных экземпляров выберите полный проект.',
                  )}
                </p>
              )}
              {options.format === 'yolo' && (
                <p>
                  {t(
                    'Каждый контур записывается отдельной строкой. Для восстановления групп в приложении сохраните layout.json.',
                  )}
                </p>
              )}
              {warning && (
                <>
                  <p role="alert">
                    {t(
                      'YOLO не поддерживает отверстия напрямую. Выберите способ преобразования или отмените экспорт.',
                    )}
                  </p>
                  <select
                    aria-label={t('Обработка отверстий')}
                    value={options.holes}
                    onChange={(event) =>
                      setOptions({ ...options, holes: event.target.value as Options['holes'] })
                    }
                  >
                    <option value="cancel">{t('Отмена')}</option>
                    <option value="bridge">{t('Соединить контуры перемычками')}</option>
                    <option value="fill">{t('Заполнить отверстия')}</option>
                  </select>
                </>
              )}
            </>
          )}
        </div>
        {error && <div role="alert">{diagnostic(error)}</div>}
        <div className="helpFooter">
          {importing ? (
            <button
              className="primary"
              disabled={!preview || processing || (mode !== 'open' && !count)}
              onClick={() => void apply()}
            >
              {t('Применить')}
            </button>
          ) : (
            <button
              className="primary"
              disabled={processing || (warning && options.holes === 'cancel')}
              onClick={() => {
                if (project && source)
                  run({
                    kind: 'export',
                    project,
                    files: source.files,
                    options: { ...options, language },
                  });
              }}
            >
              {t('Скачать ZIP')}
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
