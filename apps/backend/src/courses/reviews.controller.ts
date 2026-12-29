import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Role } from '../auth/roles.enum';
import { Roles } from '../auth/roles.decorator';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReviewQueryDto } from './dto/review-query.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post('courses/:id/reviews')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a review for a completed course enrollment' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  @ApiResponse({ status: 201, description: 'Review created successfully' })
  @ApiResponse({ status: 404, description: 'Course not found' })
  create(
    @Param('id') courseId: string,
    @Request() req: { user: { id: string } },
    @Body() dto: CreateReviewDto
  ) {
    return this.reviewsService.create(courseId, req.user.id, dto);
  }

  @Patch('courses/:id/reviews')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update the authenticated user\'s existing review for a course' })
  @ApiResponse({ status: 200, description: 'Review updated successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Course or review not found' })
  @ApiResponse({ status: 409, description: 'Conflict' })
  update(
    @Param('id') courseId: string,
    @Request() req: { user: { id: string } },
    @Body() dto: CreateReviewDto
  ) {
    return this.reviewsService.updateReview(courseId, req.user.id, dto);
  }

  @Patch('courses/:id/reviews/:reviewId/flag')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Flag a review as inappropriate' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  @ApiResponse({ status: 200, description: 'Review flagged successfully' })
  flag(@Param('id') courseId: string, @Param('reviewId') reviewId: string) {
    return this.reviewsService.flagReview(courseId, reviewId);
  }

  @Get('courses/:id/reviews')
  @ApiOperation({ summary: 'List reviews for a course' })
  @ApiResponse({ status: 400, description: 'Bad request' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Not found' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number (default: 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Results per page (default: 10)',
  })
  @ApiResponse({
    status: 200,
    description: 'Returns paginated course reviews',
    schema: {
      example: { data: [], total: 0, page: 1, limit: 10, averageRating: null },
    },
  })
  findByCourse(@Param('id') courseId: string, @Query() query: ReviewQueryDto) {
    return this.reviewsService.findByCourse(courseId, query);
  }

  @Get('surveys/:id/results')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get survey results (aggregated by default, raw anonymised responses for admins)',
  })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: ['aggregated', 'raw'],
    description: 'Response format (default: aggregated). "raw" requires ADMIN role.',
  })
  @ApiResponse({
    status: 200,
    description: 'Aggregated survey statistics',
    schema: {
      example: [
        {
          questionId: 'q1',
          answers: [{ option: 'Very satisfied', count: 12, percentage: 60 }],
        },
      ],
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Raw anonymised survey responses (admin only)',
    schema: {
      example: {
        responses: [
          {
            anonymousId: 'a3f1c2...',
            answers: [{ questionId: 'q1', option: 'Very satisfied' }],
          },
        ],
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden' })
  @ApiResponse({ status: 404, description: 'Survey not found' })
  getSurveyResults(
    @Param('id') surveyId: string,
    @Query('format') format: string | undefined,
    @Request() req: { user?: { id: string; role?: Role } },
  ) {
    const resolvedFormat = format ?? 'aggregated';

    if (resolvedFormat === 'raw') {
      if (!req.user || req.user.role !== Role.ADMIN) {
        throw new ForbiddenException('Raw survey responses require ADMIN role');
      }
      return this.reviewsService.getSurveyResultsRaw(surveyId);
    }

    return this.reviewsService.getSurveyResultsAggregated(surveyId);
  }
}
