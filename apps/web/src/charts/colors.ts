/** Tailwind 只看得到完整的類別名稱，所以每個顏色把三種用法都列出來 */
export const SERIES = [
  { bg: 'bg-series-1', stroke: 'stroke-series-1', fill: 'fill-series-1' },
  { bg: 'bg-series-2', stroke: 'stroke-series-2', fill: 'fill-series-2' },
  { bg: 'bg-series-3', stroke: 'stroke-series-3', fill: 'fill-series-3' },
  { bg: 'bg-series-4', stroke: 'stroke-series-4', fill: 'fill-series-4' },
  { bg: 'bg-series-5', stroke: 'stroke-series-5', fill: 'fill-series-5' },
] as const;
export type SeriesColor = (typeof SERIES)[number];

export const TICK = 'fill-muted font-condensed text-[12px] font-medium';
