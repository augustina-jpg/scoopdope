import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AnnouncementsService } from './announcements.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { AnnouncementQueryDto } from './dto/announcement-query.dto';

@ApiTags('announcements')
@Controller('v1/announcements')
export class AnnouncementReadsController {
  constructor(private readonly service: AnnouncementsService) {}

  /**
   * Mark an announcement as read for the authenticated user (idempotent).
   * Called automatically when the announcement is viewed or its notification is opened.
   */
  @Post(':id/read')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark an announcement as read for the current user (idempotent)' })
  @ApiResponse({
    status: 200,
    description: 'Read receipt recorded',
    schema: {
      example: {
        announcementId: '550e8400-e29b-41d4-a716-446655440000',
        userId: '550e8400-e29b-41d4-a716-446655440002',
        readAt: '2024-01-15T10:05:00Z',
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Announcement not found' })
  markRead(@Request() req: { user: { id: string } }, @Param('id') id: string) {
    return this.service.markRead(id, req.user.id);
  }
}

@ApiTags('admin / announcements')
@Controller('v1/admin/announcements')
export class AdminAnnouncementsController {
  constructor(private readonly service: AnnouncementsService) {}

  /**
   * Read-receipt statistics for an announcement (admin only)
   */
  @Get(':id/stats')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get read-receipt statistics for an announcement (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Returns read rate and the list of users who have not yet read the announcement',
    schema: {
      example: {
        total_recipients: 100,
        read_count: 42,
        unread_count: 58,
        read_rate_percent: 42,
        unread_users: [
          {
            id: '550e8400-e29b-41d4-a716-446655440002',
            email: 'user@example.com',
            username: 'user',
          },
        ],
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden - admin only' })
  @ApiResponse({ status: 404, description: 'Announcement not found' })
  getStats(@Param('id') id: string) {
    return this.service.getReadStats(id);
  }
}

@ApiTags('courses / announcements')
@Controller('v1/courses/:courseId/announcements')
export class AnnouncementsController {
  constructor(private readonly service: AnnouncementsService) {}

  /**
   * Create an announcement for a course (instructor only)
   */
  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('instructor', 'admin')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a course announcement (instructor only)' })
  @ApiResponse({
    status: 201,
    description: 'Announcement created successfully',
    schema: {
      example: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        courseId: '550e8400-e29b-41d4-a716-446655440001',
        instructorId: '550e8400-e29b-41d4-a716-446655440002',
        title: 'Course Update',
        content: 'Module 3 is now available',
        createdAt: '2024-01-15T10:00:00Z',
        instructor: {
          id: '550e8400-e29b-41d4-a716-446655440002',
          email: 'instructor@example.com',
          username: 'instructor',
          avatar: null,
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden - not the course instructor' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  create(
    @Request() req: { user: { id: string; role?: string } },
    @Body() dto: CreateAnnouncementDto,
  ) {
    return this.service.create(
      req.user.id,
      dto.courseId,
      dto.title,
      dto.body,
      req.user.role,
    );
  }

  /**
   * Get all announcements for a course (paginated and sorted)
   */
  @Get()
  @ApiOperation({ summary: 'List announcements for a course' })
  @ApiResponse({
    status: 200,
    description: 'Returns paginated and sorted announcements',
    schema: {
      example: {
        data: [
          {
            id: '550e8400-e29b-41d4-a716-446655440000',
            courseId: '550e8400-e29b-41d4-a716-446655440001',
            instructorId: '550e8400-e29b-41d4-a716-446655440002',
            title: 'Course Update',
            content: 'Module 3 is now available',
            createdAt: '2024-01-15T10:00:00Z',
            instructor: {
              id: '550e8400-e29b-41d4-a716-446655440002',
              email: 'instructor@example.com',
              username: 'instructor',
              avatar: null,
            },
          },
        ],
        total: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  async list(@Param('courseId') courseId: string, @Query() query: AnnouncementQueryDto) {
    return this.service.findByCourse(courseId, query);
  }

  /**
   * Get a single announcement by ID
   */
  @Get(':id')
  @ApiOperation({ summary: 'Get a single announcement by ID' })
  @ApiResponse({
    status: 200,
    description: 'Returns a single announcement',
    schema: {
      example: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        courseId: '550e8400-e29b-41d4-a716-446655440001',
        instructorId: '550e8400-e29b-41d4-a716-446655440002',
        title: 'Course Update',
        content: 'Module 3 is now available',
        createdAt: '2024-01-15T10:00:00Z',
        instructor: {
          id: '550e8400-e29b-41d4-a716-446655440002',
          email: 'instructor@example.com',
          username: 'instructor',
          avatar: null,
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 404, description: 'Announcement not found' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  async findOne(@Request() req: { user?: { id: string } }, @Param('id') id: string) {
    return this.service.findOne(id, req.user?.id);
  }

  /**
   * Delete an announcement (instructor only)
   */
  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('instructor', 'admin')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an announcement (instructor only)' })
  @ApiResponse({ status: 204, description: 'Announcement deleted successfully' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden - not the announcement owner' })
  @ApiResponse({ status: 404, description: 'Announcement not found' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  remove(@Request() req: { user: { id: string } }, @Param('id') id: string) {
    return this.service.remove(id, req.user.id);
  }
}
