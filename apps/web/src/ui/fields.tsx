import { DateInput } from '@ui-sdk/react/date-input';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { NumberInput, NumberInputControl, NumberInputGroup } from '@ui-sdk/react/number-input';
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from '@ui-sdk/react/select';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { CheckIcon, ChevronIcon } from './icons.tsx';

const BOX = 'min-h-10 w-full rounded-md border border-edge bg-surface text-ink data-disabled:opacity-50';
const FOCUS_WITHIN = 'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-rail';

function Labeled({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <Field invalid={error ? true : undefined} className="min-w-0">
      <FieldLabel className="mb-1 block text-sm text-muted">{label}</FieldLabel>
      {children}
      {hint && !error && <FieldDescription className="mt-1 text-xs text-muted">{hint}</FieldDescription>}
      {error && <FieldError match className="mt-1 text-xs text-critical">{error}</FieldError>}
    </Field>
  );
}

export function TextField({ label, value, onChange, hint, error, placeholder, code, required }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string;
  placeholder?: string;
  code?: boolean;
  required?: boolean;
}) {
  return (
    <Labeled label={label} hint={hint} error={error}>
      <Input
        value={value}
        onValueChange={onChange}
        placeholder={placeholder}
        required={required}
        spellCheck={!code}
        className={`${BOX} px-3 placeholder:text-muted ${code ? 'font-mono text-sm' : ''}`}
      />
    </Labeled>
  );
}

/** 打字途中，數值有效就立即套用；清空後離開欄位會回到原本的值 */
export function NumberField({ label, value, onChange, min, max, unit, hint }: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  unit?: string;
  hint?: string;
}) {
  const [empty, setEmpty] = useState(false);
  return (
    <Labeled label={label} hint={hint}>
      <NumberInput
        value={empty ? null : value}
        min={min}
        max={max}
        onValueChange={(next) => {
          setEmpty(next === null);
          if (next !== null) onChange(next);
        }}
        onValueCommit={() => setEmpty(false)}
      >
        <NumberInputGroup className={`${BOX} ${FOCUS_WITHIN} flex items-center gap-2 px-3`}>
          <NumberInputControl className="w-full min-w-0 bg-transparent outline-none" />
          {unit && <span aria-hidden="true" className="shrink-0 text-sm text-muted">{unit}</span>}
        </NumberInputGroup>
      </NumberInput>
    </Labeled>
  );
}

/** value 是不帶時區的本地時間，例如 2026-11-02T14:30:00 */
export function DateTimeField({ label, value, onChange, hint, error }: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  hint?: string;
  error?: string;
}) {
  return (
    <Labeled label={label} hint={hint} error={error}>
      <DateInput
        granularity="second"
        hourCycle={24}
        value={value}
        onValueChange={onChange}
        className={`${BOX} ${FOCUS_WITHIN} flex flex-wrap items-center px-3 [&_input]:rounded-sm [&_input]:bg-transparent [&_input]:text-center [&_input]:outline-none [&_input:focus]:bg-rail [&_input:focus]:text-rail-ink`}
      />
    </Labeled>
  );
}

interface SelectOption<T extends string> {
  value: T;
  label: string;
}

export const toOptions = <T extends string>(labels: Record<T, string>): SelectOption<T>[] =>
  (Object.entries(labels) as [T, string][]).map(([value, label]) => ({ value, label }));

/** 沒有外框標籤的下拉選單；放進表單時用 SelectField */
export function SelectBox<T extends string>({ value, options, onChange, 'aria-label': ariaLabel, className = '' }: {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  'aria-label'?: string;
  className?: string;
}) {
  return (
    <Select items={options} value={value} onValueChange={(next) => next !== null && onChange(next as T)}>
      <SelectTrigger aria-label={ariaLabel} className={`${BOX} flex cursor-pointer items-center justify-between gap-2 px-3 text-left hover:border-rail ${className}`}>
        <SelectValue className="truncate" />
        <ChevronIcon className="shrink-0 text-muted" />
      </SelectTrigger>
      <SelectContent
        sideOffset={4}
        className="max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-md border border-edge bg-surface p-1 text-ink shadow-lg outline-none transition-opacity duration-100 entering:opacity-0 leaving:opacity-0 motion-reduce:transition-none"
      >
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className="flex min-h-9 cursor-pointer items-center justify-between gap-4 rounded-sm px-2.5 outline-none data-highlighted:bg-wash data-selected:font-medium"
          >
            {option.label}
            <SelectItemIndicator className="shrink-0 text-rail"><CheckIcon /></SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SelectField<T extends string>({ label, options, ...props }: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return <Labeled label={label}><SelectBox options={toOptions(options)} {...props} /></Labeled>;
}

export function ErrorNote({ error }: { error: Error | null | undefined }) {
  return error ? (
    <p role="alert" className="my-3 border-l-3 border-critical bg-surface px-3.5 py-2.5 text-critical">{error.message}</p>
  ) : null;
}
