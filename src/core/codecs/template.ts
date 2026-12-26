import { appError } from '../model/errors';
import type { ClassTemplate } from '../model/types';

export function parseTemplate(text: string): ClassTemplate {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw appError('format', 'Некорректный JSON шаблона.');
  }
  if (
    !value ||
    typeof value !== 'object' ||
    !('classes' in value) ||
    !Array.isArray(value.classes) ||
    ('locked' in value && typeof value.locked !== 'boolean')
  )
    throw appError('format', 'Неверная структура шаблона.');
  const ids = new Set<number>(),
    keys = new Set<string>();
  for (const item of value.classes) {
    if (
      !item ||
      !Number.isSafeInteger(item.id) ||
      item.id < 1 ||
      ids.has(item.id) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      typeof item.color !== 'string' ||
      !/^#[a-f0-9]{6}$/i.test(item.color) ||
      !Array.isArray(item.attributes)
    )
      throw appError('format', 'Проверьте названия, уникальные ID от 1, цвета и атрибуты классов.');
    ids.add(item.id);
    if (item.hotkey !== undefined) {
      if (typeof item.hotkey !== 'string' || !/^[1-9]$/.test(item.hotkey) || keys.has(item.hotkey))
        throw appError('format', 'Назначьте разные клавиши от 1 до 9.');
      keys.add(item.hotkey);
    }
    const names = new Set<string>();
    for (const field of item.attributes) {
      if (
        !field ||
        typeof field.name !== 'string' ||
        !field.name.trim() ||
        names.has(field.name.trim()) ||
        !['text', 'number', 'select', 'checkbox'].includes(field.type)
      )
        throw appError('format', 'Проверьте названия и типы атрибутов.');
      names.add(field.name.trim());
      if (
        field.type === 'select' &&
        (!Array.isArray(field.options) ||
          !field.options.length ||
          field.options.some((option: unknown) => typeof option !== 'string' || !option.trim()) ||
          new Set(field.options).size !== field.options.length)
      )
        throw appError('format', 'Укажите разные непустые варианты списка.');
    }
  }
  return value as ClassTemplate;
}
