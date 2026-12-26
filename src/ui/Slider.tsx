import { t, language } from '../language';
import { useId, useState } from 'react';

type Props = {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  unit?: string;
  compact?: boolean;
  onChange: (value: number) => void;
};

export function parseSliderValue(text: string, min: number, max: number, step: number) {
  const normalized = text.trim().replace(',', '.');
  const number = Number(normalized);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized) || !Number.isFinite(number))
    return t('Введите число.');
  if (number < min || number > max) return t('Значение вне диапазона.');
  const ticks = (number - min) / step;
  if (step === 1 && !Number.isInteger(number)) return t('Введите целое число.');
  if (Math.abs(ticks - Math.round(ticks)) > 1e-10)
    return t('Допустимый шаг —') + ' ' + step.toLocaleString(language) + '.';
  return number;
}

export function Slider({
  label,
  min,
  max,
  step = 1,
  value,
  unit,
  compact = false,
  onChange,
}: Props) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const range =
    t('от') +
    ' ' +
    min.toLocaleString(language) +
    (' ' + t('до') + ' ') +
    max.toLocaleString(language);
  function commit(text: string) {
    const result = parseSliderValue(text, min, max, step);
    setDraft(null);
    if (typeof result === 'string') {
      setError(result + (' ' + t('Допустимо') + ' ') + range + '.');
      return;
    }
    setError('');
    if (result !== value) onChange(result);
  }
  return (
    <div className={compact ? 'slider compact' : 'slider'}>
      <div className="sliderValue">
        {!compact && <label htmlFor={id}>{label}</label>}
        <input
          id={id}
          type="text"
          inputMode={step === 1 ? 'numeric' : 'decimal'}
          aria-label={label + (' ' + t('— точное значение'))}
          aria-invalid={!!error}
          aria-describedby={error ? id + '-error' : undefined}
          title={label + ' · ' + range}
          value={draft ?? (language === 'ru' ? String(value).replace('.', ',') : String(value))}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => {
            setDraft(event.target.value);
            setError('');
          }}
          onBlur={() => {
            if (draft !== null) commit(draft);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setDraft(null);
              setError('');
              event.currentTarget.select();
            }
          }}
        />
        {unit && <span>{unit}</span>}
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => {
          setDraft(null);
          setError('');
          onChange(event.target.valueAsNumber);
        }}
      />
      {error && (
        <span id={id + '-error'} className="sliderError" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
