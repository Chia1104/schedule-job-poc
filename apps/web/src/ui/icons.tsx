import type { SVGProps } from 'react';

const Icon = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props} />
);

export const CheckIcon = (props: SVGProps<SVGSVGElement>) => <Icon {...props}><path d="m3.5 8.5 3 3 6-7" /></Icon>;
export const ChevronIcon = (props: SVGProps<SVGSVGElement>) => <Icon {...props}><path d="m4 6 4 4 4-4" /></Icon>;
