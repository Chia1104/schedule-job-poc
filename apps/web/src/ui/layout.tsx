import type { ReactNode } from 'react';

export const panelBox = 'rounded-lg bg-surface';

export function SectionHead({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div>
        <h2 className="font-condensed text-xl font-semibold">{title}</h2>
        {description && <p className="max-w-[84ch] text-muted">{description}</p>}
      </div>
      {children}
    </header>
  );
}

export function TableBox({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={`relative overflow-auto ${panelBox} ${className}`} role="region" aria-label={label} tabIndex={0}>
      <table className="w-full border-collapse text-left [&_:is(td,th)]:border-b [&_:is(td,th)]:border-rule [&_:is(td,th)]:px-3.5 [&_:is(td,th)]:py-2.5 [&_:is(td,th)]:align-top [&_tbody_th]:font-medium [&_tbody_tr:last-child>*]:border-b-0 [&_thead_th]:text-xs [&_thead_th]:font-medium [&_thead_th]:whitespace-nowrap [&_thead_th]:text-muted">
        {children}
      </table>
    </div>
  );
}
