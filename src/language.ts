import { english } from './english';

type Language = 'ru' | 'en';
export let language: Language = 'ru';
try {
  if (typeof localStorage !== 'undefined' && localStorage.getItem('segmentation:language') === 'en')
    language = 'en';
} catch {
  language = 'ru';
}

export function setLanguage(next: Language) {
  language = next;
  try {
    localStorage.setItem('segmentation:language', next);
  } catch {
    console.warn(
      next === 'en' ? 'Language preference could not be saved.' : 'Не удалось запомнить язык.',
    );
  }
}

export function t(text: string): string {
  if (language === 'ru') return text;
  if (Object.hasOwn(english, text)) return english[text]!;
  return text;
}

// Переводим только служебные части сообщения, сохраняя имена файлов и атрибутов.
const details = [
  'Пропущены повреждённые TIFF:',
  'Не удалось проверить формат изображения:',
  'Изменились размеры кадра:',
  'Нет изображения',
  'Нет исходника',
  'Атрибут не соответствует классу:',
  'Повторяется исходник кадра:',
  'Повреждена запись ZIP:',
  'Пустой исходник',
  'Неверная страница TIFF:',
  'Размеры не совпадают:',
  'Повторяется путь:',
  'Повторяется имя файла:',
  'Исходник изменился:',
];
export function diagnostic(text: string) {
  if (language === 'ru') return text;
  const attribute = 'Нельзя переименовать или удалить заполненный атрибут «';
  const end = '». Значения сохранены. Оставьте прежнее имя поля.';
  if (text.startsWith(attribute) && text.endsWith(end))
    return t(attribute) + text.slice(attribute.length, -end.length) + t(end);
  for (const prefix of details) {
    if (!text.startsWith(prefix + ' ')) continue;
    let detail = text.slice(prefix.length);
    for (const suffix of [
      '. Откройте общую папку с исходниками.',
      '. Выберите ZIP с подпапками.',
      '. Проверьте соответствие разметки.',
    ]) {
      if (detail.endsWith(suffix)) detail = detail.slice(0, -suffix.length) + t(suffix);
    }
    if (prefix === 'Размеры не совпадают:') detail = detail.replace(' и ', ' and ');
    return t(prefix) + detail;
  }
  return t(text);
}
