import { t } from '../language';
import { Slider } from './Slider';
import type { Frame, ClassTemplate } from '../core/model/types';
import { useEditor, select, operation, commit, reorder, replace, choose } from '../store/editor';
const set = useEditor.setState;
export function Objects({ frame, template }: { frame: Frame; template: ClassTemplate }) {
  const selected = useEditor((state) => state.selected);
  const opacity = useEditor((state) => state.opacity);
  const outline = useEditor((state) => state.outline);
  const limit = useEditor((state) => state.limit);
  const epsilon = useEditor((state) => state.epsilon);
  const classId = useEditor((state) => state.classId);
  const items = frame.annotations,
    active = items.find((item) => item.id === selected[0]);
  const label =
    template.classes.find((c) => c.id === (active?.classId ?? classId)) ?? template.classes[0];
  const options = template.classes.map((c) => (
    <option key={c.id} value={c.id}>
      {c.name}
    </option>
  ));
  function group(field: 'visible' | 'locked') {
    const members = items.filter((item) => item.classId === label?.id);
    const value =
      field === 'visible'
        ? !members.some((item) => item.visible)
        : members.some((item) => !item.locked);
    commit(items.map((item) => (item.classId === label?.id ? { ...item, [field]: value } : item)));
  }
  return (
    <div className="objects">
      <div className="row">
        <h3>
          {t('Объекты ·')} {items.length}
        </h3>
        <button
          onClick={() => {
            select('');
            choose('B');
          }}
        >
          {t('+ Маска')}
        </button>
      </div>
      {label ? (
        <>
          <label>
            {active ? t('Класс объекта') : t('Класс для рисования')}
            <select
              disabled={active?.locked}
              value={label.id}
              onChange={(event) => {
                const id = +event.target.value;
                set({ classId: id });
                if (active) replace({ ...active, classId: id, attributes: {} });
              }}
            >
              {options}
            </select>
          </label>
          <div className="row">
            <button onClick={() => group('visible')}>
              {items.some((i) => i.classId === label.id && i.visible) ? t('Скрыть') : t('Показать')}{' '}
              {t('класс')}
            </button>
            <button onClick={() => group('locked')}>
              {items.some((i) => i.classId === label.id && !i.locked) ? t('Блок.') : t('Разблок.')}{' '}
              {t('класс')}
            </button>
          </div>
        </>
      ) : (
        <p>{t('Добавьте класс на вкладке «Классы».')}</p>
      )}
      <Slider
        label={t('Заливка')}
        unit="%"
        min={0}
        max={100}
        value={opacity}
        onChange={(opacity) => set({ opacity })}
      />
      <label>
        <input
          type="checkbox"
          checked={outline}
          onChange={(e) => set({ outline: e.target.checked })}
        />{' '}
        {t('Только контур')}
      </label>
      <small>{t('Первый выбранный — основной. Shift + клик добавляет объекты.')}</small>
      {items
        .slice()
        .reverse()
        .map((item, i) => {
          const entry = template.classes.find((c) => c.id === item.classId),
            z = items.length - 1 - i;
          return (
            <div
              className={'row object ' + (selected.includes(item.id) ? 'active' : '')}
              key={item.id}
              draggable={!item.locked}
              onDragStart={(event) => event.dataTransfer.setData('text/object-id', item.id)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                reorder(event.dataTransfer.getData('text/object-id'), z);
              }}
            >
              <button
                className="grow"
                onClick={(event) => select(item.id, event.shiftKey || event.ctrlKey)}
              >
                <span className="dot" style={{ background: entry?.color }} />
                {entry?.name} · {z + 1}
                {active === item ? ' ✓' : ''}
              </button>
              <button
                title={t('Видимость (T)')}
                onClick={() => replace({ ...item, visible: !item.visible })}
              >
                {item.visible ? '◉' : '○'}
              </button>
              <button
                title={t('Блокировка (L)')}
                onClick={() => replace({ ...item, locked: !item.locked })}
              >
                {item.locked ? '🔒' : '🔓'}
              </button>
              <button
                title={t('Выше')}
                disabled={item.locked || !i}
                onClick={() => reorder(item.id, z + 1)}
              >
                ↑
              </button>
              <button
                title={t('Ниже')}
                disabled={item.locked || !z}
                onClick={() => reorder(item.id, z - 1)}
              >
                ↓
              </button>
            </div>
          );
        })}
      {active && (
        <fieldset disabled={active.locked}>
          <h3>
            {active.mask ? t('Маска') : t('Полигон')} · {label?.name}
          </h3>
          <div className="row">
            {(['occluded', 'crowd'] as const).map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={active[key]}
                  onChange={() => replace({ ...active, [key]: !active[key] })}
                />{' '}
                {key === 'crowd' ? t('Группа') : t('Заслонён')}
              </label>
            ))}
          </div>
          {label?.attributes.map((field) => {
            const value = active.attributes[field.name];
            function update(value: string | number | boolean) {
              const attributes = { ...active!.attributes, [field.name]: value };
              if (value === '') delete attributes[field.name];
              replace({ ...active!, attributes });
            }
            return (
              <label key={field.name}>
                {field.name}{' '}
                {field.type === 'checkbox' ? (
                  <input
                    type="checkbox"
                    checked={value === true}
                    onChange={(e) => update(e.target.checked)}
                  />
                ) : field.type === 'select' ? (
                  <select value={String(value ?? '')} onChange={(e) => update(e.target.value)}>
                    <option value="">{t('Не задано')}</option>
                    {field.options.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={field.type}
                    value={String(value ?? '')}
                    onChange={(e) =>
                      update(
                        field.type === 'number' && e.target.value
                          ? +e.target.value
                          : e.target.value,
                      )
                    }
                  />
                )}
              </label>
            );
          })}
          <div className="row">
            <button onClick={() => choose('cut')}>{t('Вырез полигоном')}</button>
            <button onClick={() => choose('E')}>{t('Ластик')}</button>
          </div>
          <div className="row">
            <button disabled={selected.length < 2} onClick={() => operation('union')}>
              {t('Объединить')}
            </button>
            <button
              title={t('Вычесть остальные из первого, сохранив их')}
              disabled={selected.length < 2}
              onClick={() => operation('subtract')}
            >
              {t('Вычесть')}
            </button>
          </div>
          {active.mask && (
            <label>
              {t('Упрощение, пикс.')}{' '}
              <input
                type="number"
                step=".25"
                min="0"
                value={epsilon}
                onChange={(e) => set({ epsilon: Math.max(0, +e.target.value) })}
              />
            </label>
          )}
          <button onClick={() => operation('convert')}>
            {active.mask ? t('В полигон') : t('В маску')}
          </button>
          <label>
            {t('Площадь до, пикс.')}{' '}
            <input
              type="number"
              min="1"
              value={limit}
              onChange={(e) => set({ limit: Math.max(1, +e.target.value) })}
            />
          </label>
          <div className="row">
            <button onClick={() => operation('spots')}>{t('Убрать пятна')}</button>
            <button onClick={() => operation('holes')}>{t('Заполнить дырки')}</button>
          </div>
          <button
            title={t('Удалить выделенные объекты (Delete)')}
            onClick={() => operation('delete')}
          >
            {t('Удалить выделение')}
          </button>
        </fieldset>
      )}
    </div>
  );
}
