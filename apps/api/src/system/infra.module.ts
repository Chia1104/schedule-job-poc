import type { OnApplicationShutdown } from '@nestjs/common';
import { Global, Inject, Module } from '@nestjs/common';
import type { Pool } from '@poc/core';
import { createPool, migrate } from '@poc/core';
import { InfraProbe } from '../pipeline/infra-probe.ts';

export const PG = Symbol('PG');

@Global()
@Module({
  providers: [
    {
      provide: PG,
      useFactory: async () => {
        const pool = createPool(8, 'poc-api');
        await migrate(pool);
        return pool;
      },
    },
    { provide: InfraProbe, useFactory: (pool: Pool) => new InfraProbe(pool), inject: [PG] },
  ],
  exports: [PG, InfraProbe],
})
export class InfraModule implements OnApplicationShutdown {
  constructor(
    @Inject(PG) private readonly pool: Pool,
    private readonly probe: InfraProbe,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.probe.close();
    await this.pool.end();
  }
}
