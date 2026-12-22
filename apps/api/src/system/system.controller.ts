import net from 'node:net';
import { Controller, Get } from '@nestjs/common';
import type { Component, InfraHealth } from '@poc/contracts';
import { env } from '@poc/core';

const endpoint = (url: string) => ({ host: new URL(url).hostname, port: Number(new URL(url).port) });
const TARGETS: [Component, { host: string; port: number }][] = [
  ['postgres', endpoint(env.databaseUrl)],
  ['redis', endpoint(env.redisUrl)],
  ['rabbitmq', endpoint(env.rabbitmqUrl)],
  ['kafka', endpoint(`tcp://${env.kafkaBrokers[0]}`)],
  ['sqs', endpoint(env.sqsEndpoint)],
];

@Controller('system')
export class SystemController {
  @Get('health')
  health(): Promise<InfraHealth[]> {
    return Promise.all(
      TARGETS.map(async ([component, { host, port }]) => ({
        component,
        ok: await canConnect(host, port),
        detail: `${host}:${port}`,
      })),
    );
  }
}

function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 1000 });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}
