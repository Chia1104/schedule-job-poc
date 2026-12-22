import { Module } from '@nestjs/common';
import { ExperimentsController } from './runs/experiments.controller.ts';
import { LiveController } from './runs/live.controller.ts';
import { RunnerService } from './runs/runner.service.ts';
import { RunsRepository } from './runs/runs.repository.ts';
import { SchedulesController } from './schedules/schedules.controller.ts';
import { SchedulesService } from './schedules/schedules.service.ts';
import { InfraModule } from './system/infra.module.ts';
import { SystemController } from './system/system.controller.ts';

@Module({
  imports: [InfraModule],
  controllers: [SchedulesController, ExperimentsController, LiveController, SystemController],
  providers: [SchedulesService, RunsRepository, RunnerService],
})
export class AppModule {}
