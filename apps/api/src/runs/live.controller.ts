import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import type { PipelineConfig, Run } from '@poc/contracts';
import { liveStartSchema } from '@poc/contracts';
import { RunnerService } from './runner.service.ts';
import { RunsRepository } from './runs.repository.ts';

/** 用使用者自己編輯的排程，持續運轉一組架構 */
@Controller('live')
export class LiveController {
  constructor(
    private readonly runner: RunnerService,
    private readonly repository: RunsRepository,
  ) {}

  @Get()
  async current(): Promise<{ run: Run | null }> {
    const run = await this.repository.latestLiveRun();
    return { run: run && this.runner.withLiveState(run) };
  }

  @Post('start')
  @HttpCode(200)
  start(@Body({ schema: liveStartSchema }) { pipeline }: { pipeline: PipelineConfig }) {
    return this.runner.startLive(pipeline);
  }

  @Post('stop')
  @HttpCode(200)
  stop() {
    return this.runner.stopLive();
  }
}
