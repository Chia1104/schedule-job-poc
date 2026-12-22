import { useLayoutEffect, useRef, useState } from 'react';

/** 計數型的資料把 minStep 設為 1，否則 0.5 這種刻度取整後會出現重複的標籤 */
export function niceTicks(max: number, count = 4, minStep = 0): number[] {
  if (max <= 0) return [0, 1];
  const raw = Math.max(max / count, minStep);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let i = 0; i * step < max + step * 0.999; i += 1) ticks.push(i * step);
  return ticks;
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export const secondsLabel = (ms: number) => `${Number((ms / 1000).toFixed(2))} s`;
