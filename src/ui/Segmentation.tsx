import { t } from '../language';
import { Slider } from './Slider';
import { useSegmentation, predict, applyGrab } from '../store/segmentation';
import { useEditor, choose, select } from '../store/editor';
const set = useSegmentation.setState;
export function Segmentation() {
  const tool = useEditor((state) => state.tool);
  const size = useEditor((state) => state.size);
  const selected = useEditor((state) => state.selected);
  const busy = useSegmentation((state) => state.busy);
  const stale = useSegmentation((state) => state.stale);
  const ready = useSegmentation((state) => state.ready);
  const ratio = useSegmentation((state) => state.ratio);
  const status = useSegmentation((state) => state.status);
  const tolerance = useSegmentation((state) => state.tolerance);
  const contiguous = useSegmentation((state) => state.contiguous);
  const subtract = useSegmentation((state) => state.subtract);
  const mode = useSegmentation((state) => state.mode);
  const box = useSegmentation((state) => state.box);
  const result = useSegmentation((state) => state.result);
  const radius = useSegmentation((state) => state.radius);
  const epsilon = useSegmentation((state) => state.epsilon);
  if (tool !== 'W' && tool !== 'G') return null;
  return (
    <section className="assist">
      <div className="row">
        <h3>{tool === 'G' ? 'GrabCut' : t('Волшебная палочка')}</h3>
        <button onClick={() => choose('V')}>{t('Отмена')}</button>
      </div>
      {busy && <progress value={ratio} max="1" aria-label={t('Обработка изображения')} />}
      {status && <p role="status">{t(status)}</p>}
      <fieldset disabled={busy || !ready}>
        {tool === 'W' ? (
          <>
            <Slider
              label={t('Допуск цвета')}
              min={0}
              max={255}
              value={tolerance}
              onChange={(tolerance) => set({ tolerance })}
            />
            <select
              aria-label={t('Область поиска')}
              value={contiguous ? 'local' : 'all'}
              onChange={(event) => set({ contiguous: event.target.value === 'local' })}
            >
              <option value="local">{t('Смежная область')}</option>
              <option value="all">{t('Вся картинка')}</option>
            </select>
            <div className="row">
              <button
                className={!subtract ? 'active' : ''}
                onClick={() => set({ subtract: false })}
              >
                {t('Добавить')}
              </button>
              <button className={subtract ? 'active' : ''} onClick={() => set({ subtract: true })}>
                {t('Вычесть')}
              </button>
              <button
                onClick={() => {
                  select('');
                  set({ subtract: false });
                }}
              >
                {t('Новый')}
              </button>
            </div>
            <small>
              {selected.length
                ? t('Изменится выбранный объект.')
                : t('Щёлкните по изображению для создания маски.')}
            </small>
          </>
        ) : (
          <>
            <small>{t('1. Обведите объект прямоугольником, оставив фон снаружи.')}</small>
            <div className="row">
              {(['box', 'fg', 'bg'] as const).map((key) => (
                <button
                  key={key}
                  disabled={!box && key !== 'box'}
                  className={mode === key ? 'active' : ''}
                  onClick={() => set({ mode: key })}
                >
                  {key === 'box' ? t('Рамка') : key === 'fg' ? t('Объект (FG)') : t('Фон (BG)')}
                </button>
              ))}
            </div>
            <small>{t('2. При необходимости отметьте объект зелёным и фон красным.')}</small>
            <Slider
              label={t('Размер штриха')}
              unit={t('пикс.')}
              min={1}
              max={150}
              value={size}
              onChange={(size) => useEditor.setState({ size })}
            />
            <Slider
              label={t('Сглаживание')}
              min={0}
              max={12}
              value={radius}
              onChange={(radius) =>
                set({ radius, stale: true, status: 'Нажмите «Уточнить» для обновления маски.' })
              }
            />
            <button className="primary" disabled={!box} onClick={() => void predict()}>
              {t('Уточнить')}
            </button>
            {result && !stale && (
              <>
                <Slider
                  label={t('Упрощение полигона')}
                  unit={t('пикс.')}
                  step={0.25}
                  min={0}
                  max={12}
                  value={epsilon}
                  onChange={(epsilon) => set({ epsilon })}
                />
                <small>{t('3. Создайте новый объект из выделения.')}</small>
                <div className="row">
                  <button onClick={() => applyGrab(false)}>{t('В маску')}</button>
                  <button onClick={() => applyGrab(true)}>{t('В полигон')}</button>
                </div>
              </>
            )}
          </>
        )}
      </fieldset>
    </section>
  );
}
