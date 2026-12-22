import type { RunSummary } from '@poc/contracts';
import { duration } from '../lib/format.ts';
import { TICK } from './colors.ts';
import { niceTicks, secondsLabel, useWidth } from './scale.ts';

const STATIONS = ['到期', '派發', '開始', '完成'];
const LEFT = 40;
const RIGHT = 12;
const TOP = 10;
const GAP = 38;
const AXIS = 22;

/**
 * 運行圖：橫軸是時間，每條線是一個 Job，由上往下經過四站。
 * 線越垂直代表那一段越快；在哪一站攤平，瓶頸就在那裡。
 */
export function JourneyDiagram({ summary, maxMs, label }: { summary: RunSummary; maxMs: number; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const ticks = niceTicks(maxMs, width < 480 ? 3 : 6);
  const span = ticks.at(-1)!;
  const plot = Math.max(0, width - LEFT - RIGHT);
  const x = (ms: number) => LEFT + (Math.max(0, ms) / span) * plot;
  const y = (station: number) => TOP + station * GAP;
  const height = TOP + GAP * 3 + AXIS;
  const segments: [string, string][] = [
    ['派發延遲', duration(summary.dispatchLag.p99)],
    ['排隊等待', duration(summary.queueWait.p99)],
    ['執行', duration(summary.execution.p99)],
  ];

  return (
    <div ref={ref} className="w-full">
      {width > 0 && (
        <svg
          className="block"
          width={width}
          height={height}
          role="img"
          aria-label={`${label} 的運行圖。p99：${segments.map(([k, v]) => `${k} ${v}`).join('，')}`}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line className="stroke-rule" x1={x(t)} x2={x(t)} y1={TOP} y2={y(3)} />
              <text className={TICK} x={x(t)} y={height - 6} textAnchor={t === span ? 'end' : 'middle'}>
                {secondsLabel(t)}
              </text>
            </g>
          ))}
          {STATIONS.map((name, i) => (
            <g key={name}>
              <line className="stroke-muted" x1={LEFT} x2={width - RIGHT} y1={y(i)} y2={y(i)} />
              <text className={TICK} x={LEFT - 8} y={y(i) + 4} textAnchor="end">{name}</text>
            </g>
          ))}
          {summary.trace.map((line, i) => (
            <polyline key={i} className="fill-none stroke-series-1 opacity-[0.38]" points={line.map((ms, s) => `${x(ms)},${y(s)}`).join(' ')} />
          ))}
          {segments.map(([name, value], i) => (
            <g key={name} className="group">
              <rect x={LEFT} y={y(i)} width={plot} height={GAP} className="fill-transparent group-hover:fill-rail/10" />
              <title>{`${name} p99 ${value}`}</title>
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}
