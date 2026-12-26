import { t } from '../language';
import { useEditor, tools } from '../store/editor';
import { useSegmentation } from '../store/segmentation';
export function ToolHint({ space, hasClasses }: { space: boolean; hasClasses: boolean }) {
  const tool = useEditor((state) => state.tool);
  const selected = useEditor((state) => state.selected);
  const points = useEditor((state) => state.points);
  const busy = useSegmentation((state) => state.busy);
  const status = useSegmentation((state) => state.status);
  const subtract = useSegmentation((state) => state.subtract);
  const box = useSegmentation((state) => state.box);
  const mode = useSegmentation((state) => state.mode);
  const result = useSegmentation((state) => state.result);
  const stale = useSegmentation((state) => state.stale);
  function hint() {
    if (space || tool === 'H') return t('Тяните мышью · Колесо — масштаб · 0 — вписать');
    if (tool === 'V')
      return selected.length
        ? t('Тяните вершину · Щелчок по ребру — добавить · ПКМ — удалить вершину')
        : t('Щёлкните по объекту · Shift — выбрать несколько · B — кисть');
    if (!hasClasses) return t('Сначала добавьте класс на вкладке «Классы»');
    if ((tool === 'E' || tool === 'cut' || (tool === 'W' && subtract)) && !selected.length)
      return t('Сначала выберите объект в списке справа');
    if (tool === 'N' || tool === 'cut') {
      if (!points.length)
        return tool === 'N'
          ? t('Щёлкайте по границе объекта')
          : t('Обведите область выреза щелчками');
      return (
        (points.length < 3 ? t('Нужно минимум 3 вершины') : t('Enter — замкнуть')) +
        (' ' + t('· Backspace — убрать точку · Esc — отменить'))
      );
    }
    if (tool === 'B' || tool === 'E') {
      const action =
        tool === 'E'
          ? t('Стирайте мышью')
          : selected.length
            ? t('Esc — новый объект')
            : t('Рисуйте мышью');
      return action + (' ' + t('· Ctrl + колесо или [ ] — размер'));
    }
    if (busy) return t(status) || t('Обработка…');
    if (tool === 'W')
      return subtract
        ? t('Щёлкните по цвету для вычитания')
        : t('Выберите цвет щелчком · Допуск регулируется справа');
    if (!box || mode === 'box') return t('Растяните рамку вокруг объекта');
    if (result && !stale) return t('Проверьте границы · Примените в маску или полигон');
    return (
      (mode === 'fg' ? t('Отметьте объект') : t('Отметьте фон')) +
      (' ' + t('штрихами и нажмите «Уточнить»'))
    );
  }
  const text = t(space ? tools.H : tools[tool]) + ' · ' + hint();
  return <small title={text}>{text}</small>;
}
