import {
  Controller,
  Get,
  Delete,
  Post,
  Param,
  Query,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { UserErasureService } from './user-erasure.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from './entities/user.entity';

@Controller('v1/users')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly userErasureService: UserErasureService,
  ) {}

  @Delete('me')
  @HttpCode(HttpStatus.ACCEPTED)
  async deleteMe(@Req() req: any) {
    return this.userErasureService.scheduleErasure(req.user.id);
  }

  @Post('me/erasure-request')
  @HttpCode(HttpStatus.ACCEPTED)
  async requestErasure(@Req() req: any) {
    return this.userErasureService.scheduleErasure(req.user.id);
  }

  @Get('me/erasure-request')
  async getErasureStatus(@Req() req: any) {
    return this.userErasureService.getErasureStatus(req.user.id);
  }

  @Delete('me/erasure-request')
  @HttpCode(HttpStatus.OK)
  async cancelErasure(@Req() req: any) {
    return this.userErasureService.cancelErasure(req.user.id);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN)
  async findOne(
    @Param('id') id: string,
    @Query('includeDeleted') includeDeleted?: string,
  ) {
    const user = await this.usersService.findOne(id, {
      includeDeleted: includeDeleted === 'true',
    });
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }
}