import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  Req,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { IpAllowlistGuard } from '../auth/ip-allowlist.guard';
import { Roles } from '../auth/roles.decorator';
import { CoursesService } from './courses.service';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/audit-log.entity';
import { AuditLog } from '../audit/audit-log.decorator';
import { EnrollmentsService } from '../enrollments/enrollments.service';

@ApiTags('admin-courses')
@ApiBearerAuth()
@Controller('admin/courses')
@UseGuards(JwtAuthGuard, RolesGuard, IpAllowlistGuard)
export class AdminCoursesController {
  constructor(
    private readonly coursesService: CoursesService,
    private readonly auditService: AuditService,
    private readonly enrollmentsService: EnrollmentsService,
  ) {}

  @Get()
  @Roles('admin')
  @ApiOperation({ summary: 'Get all courses with filtering and pagination (admin only)' })
  @ApiResponse({ status: 200, description: 'Paginated courses' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'status', required: false, description: 'Filter by status: draft, pending, published, archived' })
  @ApiQuery({ name: 'instructorId', required: false, description: 'Filter by instructor UUID' })
  async getCourses(
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '20',
    @Query('status') status?: string,
    @Query('instructorId') instructorId?: string,
  ) {
    return this.coursesService.findAllAdmin({
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
      status,
      instructorId,
    });
  }

  @Get(':id')
  @Roles('admin')
  @ApiOperation({ summary: 'Get a course by ID (admin view with full details)' })
  @ApiResponse({ status: 200, description: 'Course details' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async getCourse(@Param('id') id: string) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    return course;
  }

  @Get(':id/stats')
  @Roles('admin')
  @ApiOperation({ summary: 'Get course statistics (enrollments, completions, ratings)' })
  @ApiResponse({ status: 200, description: 'Course statistics' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async getCourseStats(@Param('id') id: string) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');

    const enrollmentCount = await this.enrollmentsService.countByCoursId(id);
    const completionCount = await this.enrollmentsService.countCompletedByCourseId(id);
    const averageRating = await this.coursesService.getAverageRating(id);

    return {
      enrollmentCount,
      completionCount,
      averageRating,
      completionRate: enrollmentCount > 0 ? (completionCount / enrollmentCount) * 100 : 0,
    };
  }

  @Post(':id/approve')
  @Roles('admin')
  @AuditLog('admin.course_approved')
  @ApiOperation({ summary: 'Approve a pending course for publication' })
  @ApiResponse({ status: 200, description: 'Course approved' })
  @ApiResponse({ status: 400, description: 'Course not in pending status' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async approveCourse(
    @Param('id') id: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    if (course.status !== 'pending') {
      throw new BadRequestException('Only pending courses can be approved');
    }

    const updated = await this.coursesService.update(id, { status: 'published', publishedAt: new Date() });

    await this.auditService.log(
      AuditAction.COURSE_APPROVED,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        changes: { status: { from: 'pending', to: 'published' } },
        metadata: { courseTitle: course.title },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return updated;
  }

  @Post(':id/reject')
  @Roles('admin')
  @AuditLog('admin.course_rejected')
  @ApiOperation({ summary: 'Reject a pending course' })
  @ApiResponse({ status: 200, description: 'Course rejected' })
  @ApiResponse({ status: 400, description: 'Course not in pending status' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async rejectCourse(
    @Param('id') id: string,
    @Body('reason') reason: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    if (course.status !== 'pending') {
      throw new BadRequestException('Only pending courses can be rejected');
    }

    const updated = await this.coursesService.update(id, { status: 'draft' });

    await this.auditService.log(
      AuditAction.ADMIN_ACTION,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        metadata: { action: 'course_rejected', reason, courseTitle: course.title },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return updated;
  }

  @Patch(':id/publish')
  @Roles('admin')
  @ApiOperation({ summary: 'Publish a course that is under review' })
  @ApiResponse({ status: 200, description: 'Course published' })
  @ApiResponse({ status: 400, description: 'Course not in under_review status' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async publishCourse(
    @Param('id') id: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    if (course.status !== 'under_review') {
      throw new BadRequestException('Only courses under review can be published');
    }

    const updated = await this.coursesService.publishCourse(id);

    await this.auditService.log(
      AuditAction.COURSE_APPROVED,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        changes: { status: { from: 'under_review', to: 'published' } },
        metadata: { courseTitle: course.title },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return updated;
  }

  @Patch(':id/reject')
  @Roles('admin')
  @ApiOperation({ summary: 'Reject a course that is under review, with optional notes' })
  @ApiResponse({ status: 200, description: 'Course rejected' })
  @ApiResponse({ status: 400, description: 'Course not in under_review status' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async rejectUnderReviewCourse(
    @Param('id') id: string,
    @Body('notes') notes: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    if (course.status !== 'under_review') {
      throw new BadRequestException('Only courses under review can be rejected');
    }

    const updated = await this.coursesService.rejectCourse(id, notes);

    await this.auditService.log(
      AuditAction.ADMIN_ACTION,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        changes: { status: { from: 'under_review', to: 'rejected' } },
        metadata: { action: 'course_rejected', notes, courseTitle: course.title },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return updated;
  }

  @Patch(':id/archive')
  @Roles('admin')
  @AuditLog('admin.course_archived')
  @ApiOperation({ summary: 'Archive a published course' })
  @ApiResponse({ status: 200, description: 'Course archived' })
  @ApiResponse({ status: 400, description: 'Course not in published status' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async archiveCourse(
    @Param('id') id: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    if (course.status !== 'published') {
      throw new BadRequestException('Only published courses can be archived');
    }

    const updated = await this.coursesService.update(id, { status: 'archived' });

    await this.auditService.log(
      AuditAction.COURSE_ARCHIVED,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        changes: { status: { from: 'published', to: 'archived' } },
        metadata: { courseTitle: course.title },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return updated;
  }

  @Patch(':id/unarchive')
  @Roles('admin')
  @AuditLog('admin.course_unarchived')
  @ApiOperation({ summary: 'Unarchive an archived course' })
  @ApiResponse({ status: 200, description: 'Course unarchived' })
  @ApiResponse({ status: 400, description: 'Course not in archived status' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async unarchiveCourse(
    @Param('id') id: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');
    if (course.status !== 'archived') {
      throw new BadRequestException('Only archived courses can be unarchived');
    }

    const updated = await this.coursesService.update(id, { status: 'published' });

    await this.auditService.log(
      AuditAction.COURSE_UNARCHIVED,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        changes: { status: { from: 'archived', to: 'published' } },
        metadata: { courseTitle: course.title },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return updated;
  }

  @Delete(':id')
  @Roles('admin')
  @AuditLog('admin.course_deleted')
  @ApiOperation({ summary: 'Soft-delete a course (admin only). Sets deleted_at; the row is preserved.' })
  @ApiResponse({ status: 200, description: 'Course soft-deleted' })
  @ApiResponse({ status: 400, description: 'Cannot delete published or pending courses without archiving first' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async deleteCourse(
    @Param('id') id: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    const course = await this.coursesService.findOne(id);
    if (!course) throw new NotFoundException('Course not found');

    if (course.status === 'published' || course.status === 'pending') {
      throw new BadRequestException('Cannot delete published or pending courses. Archive first.');
    }

    await this.coursesService.softDelete(id);

    await this.auditService.log(
      AuditAction.COURSE_DELETED,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        metadata: { courseTitle: course.title, operation: 'soft_delete' },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return { success: true, deleted: 'soft' };
  }

  @Delete(':id/purge')
  @Roles('admin')
  @ApiOperation({
    summary: 'Hard-delete a course permanently (admin only). Requires purge=true query param.',
    description:
      'Irreversible. Only use after the retention window (e.g. GDPR erasure). ' +
      'Certificates for this course are preserved because the FK is SET NULL.',
  })
  @ApiResponse({ status: 200, description: 'Course permanently deleted' })
  @ApiResponse({ status: 400, description: 'purge=true query param is required' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  async hardDeleteCourse(
    @Param('id') id: string,
    @Query('purge') purge: string,
    @Req() req: { user: { id: string }; ip: string; headers: Record<string, string> },
  ) {
    if (purge !== 'true') {
      throw new BadRequestException(
        'Hard-delete requires the purge=true query parameter to prevent accidental data loss.',
      );
    }

    // Load with withDeleted so an already-soft-deleted course can be purged.
    const course = await this.coursesService.findOneAdmin(id);
    if (!course) throw new NotFoundException('Course not found');

    await this.coursesService.hardDelete(id);

    await this.auditService.log(
      AuditAction.COURSE_DELETED,
      req.user.id,
      true,
      {
        resourceType: 'course',
        resourceId: id,
        metadata: { courseTitle: course.title, operation: 'hard_delete' },
        ipAddress: req.ip,
        userAgent: req.headers?.['user-agent'],
      },
    );

    return { success: true, deleted: 'hard' };
  }
}