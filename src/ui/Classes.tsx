import { diagnostic, t } from '../language';
import { appError, isAppError } from '../core/model/errors';
import { useMemo, useRef, useState } from 'react';
import { parseTemplate } from '../core/codecs/template';
import type { AnnotationClass, AttributeDefinition, ClassTemplate } from '../core/model/types';
import { updateClasses, useSession } from '../store/session';

const types = { text: 'Текст', number: 'Число', checkbox: 'Флажок', select: 'Список' };
export function Classes({ template }: { template: ClassTemplate }) {
  const { classes, locked } = template;
  const [draft, setDraft] = useState<AnnotationClass>();
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  function edit(item: AnnotationClass) {
    setDraft(structuredClone(item));
    setError('');
    dialog.current!.showModal();
  }
  function attribute(index: number, field?: AttributeDefinition) {
    if (!draft) return;
    const attributes = draft.attributes.slice();
    if (field) attributes[index] = field;
    else attributes.splice(index, 1);
    setDraft({ ...draft, attributes });
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' }),
    );
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'classes-template.json';
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  const frames = useSession((state) => state.project?.frames);
  const used = useMemo(() => {
    const ids = new Set<number>();
    for (const frame of frames ?? []) for (const item of frame.annotations) ids.add(item.classId);
    return ids;
  }, [frames]);
  async function load(file: File) {
    try {
      if (file.size > 8 * 1024 * 1024)
        throw appError('editor', t('Шаблон классов превышает 8 МиБ.'));
      const next = parseTemplate(await file.text());
      if (useSession.getState().project?.classTemplate !== template || locked) return;
      if (
        classes.some(
          (item) => used.has(item.id) && !next.classes.some((entry) => entry.id === item.id),
        )
      )
        throw appError('editor', t('Шаблон не содержит класс используемого объекта.'));
      if (!classes.length || confirm(t('Заменить текущий набор классов?'))) updateClasses(next);
    } catch (reason) {
      useSession.setState({
        error: isAppError(reason) ? reason.message : t('Не удалось прочитать шаблон.'),
      });
    }
  }
  return (
    <>
      <div className="row">
        <h3>
          {t('Классы ·')} {classes.length}
        </h3>
        <button
          disabled={locked}
          onClick={() =>
            edit({
              id: Math.max(0, ...classes.map((item) => item.id)) + 1,
              name: '',
              color: '#39c7af',
              attributes: [],
            })
          }
        >
          {t('+ Класс')}
        </button>
      </div>
      {classes.map((item) => (
        <div className="row classItem" key={item.id}>
          <span className="dot" style={{ background: item.color }} />
          <button
            disabled={locked}
            className="grow"
            onClick={() => edit(item)}
            title={t('Редактировать класс')}
          >
            {item.id} · {item.name} {item.hotkey && '[' + item.hotkey + ']'}
          </button>
          <button
            title={t('Удалить класс')}
            disabled={locked || used.has(item.id)}
            onClick={() => {
              if (confirm(t('Удалить класс «') + item.name + t('»?')))
                updateClasses({ ...template, classes: classes.filter((entry) => entry !== item) });
            }}
          >
            ×
          </button>
        </div>
      ))}
      {!classes.length && <p>{t('Добавьте класс или импортируйте шаблон.')}</p>}
      <hr />
      <div className="row">
        <label className="button" aria-disabled={!!locked}>
          {t('Импорт')}
          <input
            hidden
            type="file"
            accept=".json"
            disabled={locked}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void load(file);
              event.target.value = '';
            }}
          />
        </label>
        <button onClick={download}>{t('Экспорт JSON')}</button>
      </div>
      <button
        className="lock"
        onClick={() => {
          if (!locked || confirm(t('Разблокировать редактирование классов и атрибутов?')))
            updateClasses({ ...template, locked: !locked });
        }}
      >
        {locked ? t('Разблокировать классы') : t('Заблокировать классы')}
      </button>
      <dialog ref={dialog}>
        {draft && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (locked) return;
              const next = classes.slice();
              const index = classes.findIndex((item) => item.id === draft.id);
              next[index < 0 ? next.length : index] = draft;
              try {
                updateClasses(parseTemplate(JSON.stringify({ ...template, classes: next })));
                dialog.current!.close();
              } catch (reason) {
                setError(
                  isAppError(reason)
                    ? reason.message
                    : t('Не удалось сохранить класс. Проверьте название, цвет и атрибуты.'),
                );
              }
            }}
          >
            <h2>
              {t('Класс №')} {draft.id}
            </h2>
            <div className="row">
              <input
                aria-label={t('Цвет')}
                type="color"
                value={draft.color}
                onChange={(event) =>
                  setDraft({ ...draft, color: event.target.value as AnnotationClass['color'] })
                }
              />
              <input
                className="grow"
                placeholder={t('Название класса')}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
              <select
                aria-label={t('Клавиша')}
                value={draft.hotkey ?? ''}
                onChange={(event) => {
                  const next = { ...draft };
                  if (event.target.value)
                    next.hotkey = event.target.value as NonNullable<AnnotationClass['hotkey']>;
                  else delete next.hotkey;
                  setDraft(next);
                }}
              >
                <option value="">{t('Без клавиши')}</option>
                {Array.from('123456789', (key) => (
                  <option key={key}>{key}</option>
                ))}
              </select>
            </div>
            <h3>{t('Атрибуты')}</h3>
            {draft.attributes.map((field, index) => (
              <div key={index}>
                <div className="row">
                  <input
                    className="grow"
                    placeholder={t('Название атрибута')}
                    value={field.name}
                    onChange={(event) => attribute(index, { ...field, name: event.target.value })}
                  />
                  <select
                    value={field.type}
                    onChange={(event) => {
                      const type = event.target.value as AttributeDefinition['type'];
                      attribute(
                        index,
                        type === 'select'
                          ? { name: field.name, type, options: [] }
                          : { name: field.name, type },
                      );
                    }}
                  >
                    {Object.entries(types).map(([key, title]) => (
                      <option key={key} value={key}>
                        {t(title)}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => attribute(index)}>
                    ×
                  </button>
                </div>
                {field.type === 'select' && (
                  <textarea
                    placeholder={t('Каждый вариант с новой строки')}
                    value={field.options.join('\n')}
                    onChange={(event) =>
                      attribute(index, { ...field, options: event.target.value.split('\n') })
                    }
                  />
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => attribute(draft.attributes.length, { name: '', type: 'text' })}
            >
              {t('+ Атрибут')}
            </button>
            {error && <p role="alert">{diagnostic(error)}</p>}
            <hr />
            <div className="row">
              <button type="button" onClick={() => dialog.current?.close()}>
                {t('Отмена')}
              </button>
              <button className="primary">{t('Сохранить')}</button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
