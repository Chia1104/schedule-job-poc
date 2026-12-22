import type { ButtonProps } from '@ui-sdk/react/button';
import { Button as BaseButton } from '@ui-sdk/react/button';

const BASE = 'inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap data-disabled:cursor-not-allowed data-disabled:opacity-50';
const BOX = `${BASE} min-h-10 rounded-md border px-4 font-medium`;

const VARIANT = {
  outline: `${BOX} border-edge bg-surface text-ink hover:border-rail hover:bg-wash`,
  primary: `${BOX} border-rail bg-rail text-rail-ink hover:not-data-disabled:brightness-110`,
  danger: `${BOX} border-edge bg-surface text-critical hover:border-critical`,
  link: `${BASE} rounded-sm py-0.5 text-rail hover:not-data-disabled:underline`,
  'danger-link': `${BASE} rounded-sm py-0.5 text-critical hover:not-data-disabled:underline`,
} as const;

export type ButtonVariant = keyof typeof VARIANT;

/** Dialog 等元件的 trigger 也要長得像按鈕，所以樣式可以單獨取用 */
export const buttonClass = (variant: ButtonVariant = 'outline', extra = '') => `${VARIANT[variant]} ${extra}`;

export function Button({ variant, className = '', ...props }: Omit<ButtonProps, 'className'> & { variant?: ButtonVariant; className?: string }) {
  return <BaseButton className={buttonClass(variant, className)} {...props} />;
}
