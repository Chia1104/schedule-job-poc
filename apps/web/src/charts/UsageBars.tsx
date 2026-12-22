import type { ComponentUsage } from '@poc/contracts';
import { Hint, HintArea } from '../ui/hint.tsx';
import { COMPONENT_GROUPS } from './components.ts';

export interface UsageRow {
  id: string;
  label: string;
  usage: ComponentUsage[];
}

/** 每組架構一條堆疊長條，依元件拆分用量 */
export function UsageBars({ title, rows, value, format }: {
  title: string;
  rows: UsageRow[];
  value: (usage: ComponentUsage) => number;
  format: (n: number) => string;
}) {
  const data = rows.map((row) => {
    const parts = COMPONENT_GROUPS.map((group) => ({
      ...group,
      amount: row.usage
        .filter((u) => (group.members as readonly string[]).includes(u.component))
        .reduce((sum, u) => sum + value(u), 0),
    })).filter((p) => p.amount > 0);
    return { ...row, parts, total: parts.reduce((sum, p) => sum + p.amount, 0) };
  });
  const max = Math.max(...data.map((d) => d.total), Number.EPSILON);
  const present = COMPONENT_GROUPS.filter((g) => data.some((d) => d.parts.some((p) => p.key === g.key)));

  return (
    <figure className="bg-surface px-6 py-5">
      <figcaption className="mb-2 flex flex-wrap justify-between gap-x-4 gap-y-1 font-medium">
        <span>{title}</span>
        <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs font-normal text-muted">
          {present.map((g) => (
            <span key={g.key} className="inline-flex items-center gap-1.5"><i className={`size-2.5 rounded-xs ${g.color.bg}`} />{g.label}</span>
          ))}
        </span>
      </figcaption>
      <HintArea aria-label={`${title}明細`}>
        {data.map((row) => (
          <div key={row.id} className="py-1.5">
            <div className="text-sm text-muted">{row.label}</div>
            <div className="grid grid-cols-[1fr_4rem] items-center gap-2.5">
              <div className="flex h-4 gap-0.5" style={{ width: `${(row.total / max) * 100}%` }}>
                {row.parts.map((p) => (
                  <Hint
                    key={p.key}
                    text={`${p.label} ${format(p.amount)}`}
                    aria-label={`${row.label}，${title}，${p.label} ${format(p.amount)}`}
                    className={`min-w-0.5 basis-0 last:rounded-r-sm hover:brightness-110 ${p.color.bg}`}
                    style={{ flexGrow: p.amount }}
                  />
                ))}
              </div>
              <span className="font-medium">{format(row.total)}</span>
            </div>
          </div>
        ))}
      </HintArea>
    </figure>
  );
}
