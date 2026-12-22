import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import type { ScheduleInput, Timing } from '@poc/contracts';
import { scheduleInputSchema, timingSchema } from '@poc/contracts';
import { SchedulesService } from './schedules.service.ts';

@Controller('schedules')
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  list() {
    return this.schedules.list();
  }

  @Post()
  create(@Body({ schema: scheduleInputSchema }) input: ScheduleInput) {
    return this.schedules.create(input);
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body({ schema: timingSchema }) timing: Timing) {
    return this.schedules.preview(timing);
  }

  @Get('executions')
  executions() {
    return this.schedules.recentExecutions(50);
  }

  @Put(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body({ schema: scheduleInputSchema }) input: ScheduleInput) {
    return this.schedules.update(id, input);
  }

  @Post(':id/trigger')
  @HttpCode(200)
  trigger(@Param('id', ParseIntPipe) id: number) {
    return this.schedules.trigger(id);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.schedules.remove(id);
  }
}
