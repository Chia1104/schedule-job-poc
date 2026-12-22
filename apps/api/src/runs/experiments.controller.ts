import {
  Body, ConflictException, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post,
} from '@nestjs/common';
import type { Experiment, ExperimentInput } from '@poc/contracts';
import { experimentInputSchema } from '@poc/contracts';
import { RunnerService } from './runner.service.ts';
import { RunsRepository } from './runs.repository.ts';

@Controller('experiments')
export class ExperimentsController {
  constructor(
    private readonly runner: RunnerService,
    private readonly repository: RunsRepository,
  ) {}

  @Get()
  list() {
    return this.repository.listExperiments();
  }

  @Post()
  create(@Body({ schema: experimentInputSchema }) input: ExperimentInput) {
    return this.runner.enqueue(input);
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<Experiment> {
    const experiment = await this.repository.getExperiment(id);
    return { ...experiment, runs: experiment.runs.map((run) => this.runner.withLiveState(run)) };
  }

  @Post(':id/cancel')
  @HttpCode(204)
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.runner.cancel(id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    if (this.runner.isBusyWith(id)) throw new ConflictException('實驗執行中，請先取消');
    await this.repository.deleteExperiment(id);
  }
}
