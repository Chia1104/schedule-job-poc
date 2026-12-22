import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * 模擬被排程呼叫的目標系統：等待指定的時間後回應，並從對方的角度記錄被呼叫的情形。
 *
 *   POST /work?ms=50&fail=0.05
 *   GET  /stats?scope=<runId>
 */
interface Stats {
  calls: number;
  failed: number;
  /** 同一次執行、同一次嘗試被重複呼叫的次數 */
  repeated: number;
  inFlight: number;
  peakInFlight: number;
}

const MAX_SCOPES = 20;
const scopes = new Map<string, { stats: Stats; seen: Set<string> }>();

function scopeOf(name: string) {
  let entry = scopes.get(name);
  if (!entry) {
    entry = { stats: { calls: 0, failed: 0, repeated: 0, inFlight: 0, peakInFlight: 0 }, seen: new Set() };
    scopes.set(name, entry);
    if (scopes.size > MAX_SCOPES) scopes.delete(scopes.keys().next().value!);
  }
  return entry;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url!, 'http://localhost');
  if (url.pathname === '/stats') {
    response.setHeader('content-type', 'application/json').end(JSON.stringify(scopeOf(url.searchParams.get('scope') ?? '').stats));
    return;
  }
  const { stats, seen } = scopeOf(String(request.headers['x-scope'] ?? ''));
  const key = `${request.headers['x-execution-id']}#${request.headers['x-attempt']}`;
  if (seen.has(key)) stats.repeated += 1;
  seen.add(key);
  stats.calls += 1;
  stats.inFlight += 1;
  stats.peakInFlight = Math.max(stats.peakInFlight, stats.inFlight);
  await sleep(Number(url.searchParams.get('ms') ?? 0));
  stats.inFlight -= 1;
  const failed = Math.random() < Number(url.searchParams.get('fail') ?? 0);
  if (failed) stats.failed += 1;
  response.writeHead(failed ? 500 : 200).end();
});

server.listen({ port: Number(process.env.PORT ?? 4200), host: '127.0.0.1', backlog: 4096 });
