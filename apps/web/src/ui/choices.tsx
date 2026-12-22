import { Checkbox, CheckboxGroup, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { Switch as BaseSwitch, SwitchThumb } from '@ui-sdk/react/switch';
import type { ReactNode } from 'react';
import { CheckIcon } from './icons.tsx';

export interface Choice<T extends string> {
  value: T;
  label: string;
  description: string;
}

interface ChoicesProps<T extends string> {
  'aria-label': string;
  choices: readonly Choice<T>[];
  className?: string;
}

const MARK = 'mt-1 grid size-4 shrink-0 cursor-pointer place-items-center border border-edge bg-surface data-checked:border-rail data-checked:bg-rail data-checked:text-rail-ink';

function Row({ choice, children }: { choice: Choice<string>; children: ReactNode }) {
  return (
    <Field className="flex gap-2.5 py-1.5">
      {children}
      <div className="min-w-0">
        <FieldLabel className="cursor-pointer">{choice.label}</FieldLabel>
        <FieldDescription className="text-xs text-muted">{choice.description}</FieldDescription>
      </div>
    </Field>
  );
}

export function RadioChoices<T extends string>({ choices, value, onChange, ...props }: ChoicesProps<T> & {
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <RadioGroup value={value} onValueChange={(next) => next !== null && onChange(next)} {...props}>
      {choices.map((choice) => (
        <Row key={choice.value} choice={choice}>
          <Radio value={choice.value} className={`${MARK} rounded-full`}>
            <RadioIndicator className="size-1.5 rounded-full bg-rail-ink" />
          </Radio>
        </Row>
      ))}
    </RadioGroup>
  );
}

/** 至少保留一個選項；結果依 choices 的順序排列 */
export function CheckboxChoices<T extends string>({ choices, value, onChange, ...props }: ChoicesProps<T> & {
  value: T[];
  onChange: (value: T[]) => void;
}) {
  return (
    <CheckboxGroup
      value={value}
      onValueChange={(next, details) => {
        if (next.length === 0) details.cancel();
        else onChange(choices.map((c) => c.value).filter((v) => next.includes(v)));
      }}
      {...props}
    >
      {choices.map((choice) => (
        <Row key={choice.value} choice={choice}>
          <Checkbox value={choice.value} className={`${MARK} rounded-sm`}>
            <CheckboxIndicator><CheckIcon width={12} height={12} /></CheckboxIndicator>
          </Checkbox>
        </Row>
      ))}
    </CheckboxGroup>
  );
}

export function Switch({ checked, onChange, 'aria-label': ariaLabel }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  'aria-label'?: string;
}) {
  return (
    <BaseSwitch
      checked={checked}
      onCheckedChange={onChange}
      aria-label={ariaLabel}
      className="inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-edge p-0.5 transition-colors data-checked:bg-rail motion-reduce:transition-none"
    >
      <SwitchThumb className="size-4 rounded-full bg-surface transition-[translate] data-checked:translate-x-4 motion-reduce:transition-none" />
    </BaseSwitch>
  );
}
