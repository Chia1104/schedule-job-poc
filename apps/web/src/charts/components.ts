import type { Component } from '@poc/contracts';
import type { SeriesColor } from './colors.ts';
import { SERIES } from './colors.ts';

/** 圖表固定用五類：三種佇列容器同一時間只會出現一種，共用一個顏色 */
export const COMPONENT_GROUPS = [
  { key: 'worker', label: 'Worker', color: SERIES[0], members: ['worker'] },
  { key: 'dispatcher', label: '派發節點', color: SERIES[1], members: ['dispatcher'] },
  { key: 'postgres', label: 'Postgres', color: SERIES[2], members: ['postgres'] },
  { key: 'redis', label: 'Redis', color: SERIES[3], members: ['redis'] },
  { key: 'broker', label: '佇列服務', color: SERIES[4], members: ['rabbitmq', 'kafka', 'sqs'] },
] as const satisfies readonly { key: string; label: string; color: SeriesColor; members: readonly Component[] }[];
