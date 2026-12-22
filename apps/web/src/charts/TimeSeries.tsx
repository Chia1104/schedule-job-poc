import type { KeyboardEvent } from 'react';
import { useState } from 'react';
import type { SeriesColor } from './colors.ts';
import { TICK } from './colors.ts';
import { niceTicks, secondsLabel, useWidth } from './scale.ts';

export interface Series {
  label: string;
  color: SeriesColor;
  values: number[];
}

const LEFT = 48;
const RIGHT = 12;
const TOP = 8;
const AXIS = 22;

export function TimeSeries({
  title, times, series, format, height = 150, integer = false, step = false, area = false, maxTime,
}: {
  title: string;
  /** 每個取樣點的毫秒數，由小到大 */
  times: number[];
  series: Series[];
  format: (n: number) => string;
  height?: number;
  /** 數值是個數，刻度不出現小數 */
  integer?: boolean;
  step?: boolean;
  area?: boolean;
  maxTime?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const from = times[0] ?? 0;
  const to = Math.max(maxTime ?? 0, times.at(-1) ?? 0, from + 1000);
  const plotWidth = Math.max(1, width - LEFT - RIGHT);
  const bottom = height - AXIS;
  const yTicks = niceTicks(Math.max(0, ...series.flatMap((s) => s.values)), 3, integer ? 1 : 0);
  const top = yTicks.at(-1)!;
  const x = (t: number) => LEFT + ((t - from) / (to - from)) * plotWidth;
  const y = (v: number) => bottom - (v / top) * (bottom - TOP);
  const [, xStep = 1] = niceTicks((to - from) / 1000, width < 480 ? 3 : 6);
  const xTicks: number[] = [];
  for (let t = Math.ceil(from / 1000 / xStep) * xStep * 1000; t <= to; t += xStep * 1000) xTicks.push(t);

  const path = (values: number[]) =>
    values
      .map((v, i) => {
        if (i === 0) return `M${x(times[0]!)},${y(v)}`;
        return step ? `H${x(times[i]!)}V${y(v)}` : `L${x(times[i]!)},${y(v)}`;
      })
      .join('');

  const nearest = (clientX: number, left: number) => {
    const t = from + ((clientX - left - LEFT) / plotWidth) * (to - from);
    let best = 0;
    times.forEach((v, i) => {
      if (Math.abs(v - t) < Math.abs(times[best]! - t)) best = i;
    });
    setHover(best);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!delta) return;
    event.preventDefault();
    setHover((h) => Math.min(times.length - 1, Math.max(0, (h ?? 0) + delta)));
  };

  const active = hover !== null && hover < times.length ? hover : null;
  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap justify-between gap-x-4 gap-y-1 font-medium">
        <span>{title}</span>
        {series.length > 1 && (
          <span className="flex flex-wrap gap-x-3.5 gap-y-1 text-xs font-normal text-muted">
            {series.map((s) => (
              <span key={s.label} className="inline-flex items-center gap-1.5"><i className={`h-0.5 w-3 ${s.color.bg}`} />{s.label}</span>
            ))}
          </span>
        )}
      </figcaption>
      <div
        ref={ref}
        className="relative w-full"
        tabIndex={0}
        role="img"
        aria-label={`${title}，用左右鍵逐點查看`}
        onKeyDown={onKeyDown}
        onPointerMove={(e) => nearest(e.clientX, e.currentTarget.getBoundingClientRect().left)}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
      >
        {width > 0 && times.length > 0 && (
          <svg className="block" width={width} height={height} aria-hidden="true">
            {yTicks.map((t) => (
              <g key={t}>
                <line className="stroke-rule" x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} />
                <text className={TICK} x={LEFT - 8} y={y(t) + 4} textAnchor="end">{format(t)}</text>
              </g>
            ))}
            {xTicks.map((t) => (
              <text key={t} className={TICK} x={x(t)} y={height - 6} textAnchor="middle">{secondsLabel(t)}</text>
            ))}
            {series.map((s) => (
              <g key={s.label}>
                {area && (
                  <path d={`${path(s.values)}L${x(times.at(-1)!)},${bottom}L${x(times[0]!)},${bottom}Z`} className={`opacity-10 ${s.color.fill}`} />
                )}
                <path d={path(s.values)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={`fill-none ${s.color.stroke}`} />
              </g>
            ))}
            {active !== null && (
              <>
                <line className="stroke-muted" x1={x(times[active]!)} x2={x(times[active]!)} y1={TOP} y2={bottom} />
                {series.map((s) => (
                  <circle key={s.label} strokeWidth={2} className={`stroke-surface ${s.color.fill}`} r={4} cx={x(times[active]!)} cy={y(s.values[active]!)} />
                ))}
              </>
            )}
          </svg>
        )}
        {active !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 rounded-md bg-ink px-3 py-2 text-xs whitespace-nowrap text-surface"
            style={x(times[active]!) > width / 2 ? { right: width - x(times[active]!) + 12 } : { left: x(times[active]!) + 12 }}
          >
            <div className="opacity-75">{secondsLabel(times[active]!)}</div>
            {series.map((s) => (
              <div key={s.label} className="flex items-center gap-2">
                <i className={`h-0.5 w-3 ${s.color.bg}`} />
                <strong>{format(s.values[active]!)}</strong>
                <span>{s.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
