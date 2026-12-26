import { expect, test } from 'vitest';
import { parseSliderValue } from './Slider';

test('Для кисти допускаются только целые значения в границах ползунка', () => {
  for (const value of [1, 25, 512]) expect(parseSliderValue(String(value), 1, 512, 1)).toBe(value);
  for (const text of ['0', '513', '-1', '1,5', '', '  ', '12px', 'abc'])
    expect(parseSliderValue(text, 1, 512, 1)).toBeTypeOf('string');
});
test('Точка и запятая работают с шагом гаммы и упрощения полигона', () => {
  for (const text of ['1,23', '1.23']) expect(parseSliderValue(text, 0.1, 4, 0.01)).toBe(1.23);
  expect(parseSliderValue('1.234', 0.1, 4, 0.01)).toContain('0,01');
  expect(parseSliderValue('0,75', 0, 12, 0.25)).toBe(0.75);
  expect(parseSliderValue('0.8', 0, 12, 0.25)).toContain('0,25');
});
