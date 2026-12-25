import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { DlqService } from './dlq.service';

export interface DlqListQuery {
  status?: string;
  jobType?: string;
  limit?: string;
  offset?: string;
}

@Controller('api/v1/admin/dlq')
@UseGuards(RolesGuard)
@Roles('admin')
export class DlqController {
  constructor(private readonly dlqService: DlqService) {}

  @Get()
  async list(@Query() query: DlqListQuery) {
    const limit = query.limit ? parseInt(query.limit, 10) : 50;
    const offset = query.offset ? parseInt(query.offset, 10) : 0;

    const result = await this.dlqService.list({
      status: query.status,
      jobType: query.jobType,
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 50,
      offset: Number.isFinite(offset) && offset >= 0 ? offset : 0,
    });

    return {
      data: result.items,
      total: result.total,
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, 200) : 50,
      offset: Number.isFinite(offset) && offset >= 0 ? offset : 0,
    };
  }

  @Post(':id/replay')
  @HttpCode(HttpStatus.OK)
  async replay(@Param('id', new ParseUUIDPipe()) id: string, @Body() body?: Record<string, unknown>) {
    return this.dlqService.replay(id, body);
  }
}