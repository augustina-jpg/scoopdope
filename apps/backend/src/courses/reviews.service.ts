import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { QueryFailedError, Repository } from 'typeorm';
import { Enrollment } from '../enrollments/enrollment.entity';
import { Progress } from '../progress/progress.entity';
import { Course } from './course.entity';
import { CreateReviewDto } from './dto/create-review.dto';
import { ReviewQueryDto } from './dto/review-query.dto';
import { UpdateReviewDto } from './dto/update-review.dto';
import { Review } from './review.entity';

export type SurveyResultsFormat = 'aggregated' | 'raw';

export interface AggregatedAnswerOption {
  option: string;
  count: number;
  percentage: number;
}

export interface AggregatedQuestionResult {
  questionId: string;
  answers: AggregatedAnswerOption[];
}

export interface AggregatedSurveyResults {
  format: 'aggregated';
  questions: AggregatedQuestionResult[];
}

export interface RawSurveyResponse {
  anonymousId: string;
  answers: Array<{ questionId: string; option: string }>;
}

export interface RawSurveyResults {
  format: 'raw';
  responses: RawSurveyResponse[];
}

export type SurveyResults = AggregatedSurveyResults | RawSurveyResults;

interface StoredSurveyResponse {
  userId: string;
  answers: Array<{ questionId: string; option: string }>;
}

@Injectable()
export class ReviewsService {
  constructor(
    @InjectRepository(Review)
    private readonly reviewRepo: Repository<Review>,
    @InjectRepository(Enrollment)
    private readonly enrollmentRepo: Repository<Enrollment>,
    @InjectRepository(Progress)
    private readonly progressRepo: Repository<Progress>,
    @InjectRepository(Course)
    private readonly courseRepo: Repository<Course>,
    private readonly configService: ConfigService
  ) {}

  async create(courseId: string, userId: string, dto: CreateReviewDto) {
    await this.ensureCourseExists(courseId);

    const existing = await this.reviewRepo.findOne({ where: { courseId, userId } });
    if (existing) {
      throw new ConflictException('You have already reviewed this course');
    }

    const enrollment = await this.enrollmentRepo.findOne({
      where: { courseId, userId },
    });

    if (!enrollment) {
      throw new ForbiddenException('You must be enrolled to review this course');
    }

    const progress = await this.progressRepo.findOne({ where: { courseId, userId } });
    if (!progress || progress.progressPct < 50) {
      throw new ForbiddenException('You must complete at least 50% of the course to review it');
    }

    const review = this.reviewRepo.create({
      courseId,
      userId,
      rating: dto.rating,
      comment: dto.text?.trim() || dto.comment?.trim() || null,
    });

    try {
      return await this.reviewRepo.save(review);
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException('You have already reviewed this course');
      }
      throw error;
    }
  }

  async updateReview(courseId: string, userId: string, dto: UpdateReviewDto) {
    await this.ensureCourseExists(courseId);

    const review = await this.reviewRepo.findOne({ where: { courseId, userId } });
    if (!review) {
      throw new NotFoundException('Review not found');
    }

    if (dto.rating !== undefined) {
      review.rating = dto.rating;
    }
    if (dto.comment !== undefined) {
      review.comment = dto.comment?.trim() || null;
    }

    return this.reviewRepo.save(review);
  }

  async findByCourse(courseId: string, query: ReviewQueryDto = {}) {
    await this.ensureCourseExists(courseId);

    const { page = 1, limit = 10, sort = 'recent' } = query;
    const offset = (page - 1) * limit;

    const [data, total] = await this.reviewRepo.findAndCount({
      where: { courseId },
      order: sort === 'highest' ? { rating: 'DESC', createdAt: 'DESC' } : { createdAt: 'DESC' },
      relations: ['user'],
      skip: offset,
      take: limit,
    });

    const ratingSummary = await this.reviewRepo
      .createQueryBuilder('review')
      .select('AVG(review.rating)', 'averageRating')
      .where('review.courseId = :courseId', { courseId })
      .getRawOne<{ averageRating: string | null }>();

    return {
      data,
      total,
      page,
      limit,
      averageRating:
        ratingSummary?.averageRating == null ? null : Number(ratingSummary.averageRating),
    };
  }

  async flagReview(courseId: string, reviewId: string) {
    await this.ensureCourseExists(courseId);
    const review = await this.reviewRepo.findOne({ where: { id: reviewId, courseId } });
    if (!review) {
      throw new NotFoundException('Review not found');
    }
    review.flagged = true;
    return this.reviewRepo.save(review);
  }

  /**
   * Returns survey results in either aggregated (default, public) or raw
   * (admin-only, anonymised) format.
   *
   * NOTE: callers must enforce the ADMIN role check before requesting the
   * `raw` format; this method intentionally does not perform authorization.
   */
  async getSurveyResults(
    surveyId: string,
    format: SurveyResultsFormat = 'aggregated'
  ): Promise<SurveyResults> {
    const responses = await this.loadSurveyResponses(surveyId);

    if (format === 'raw') {
      return this.buildRawResults(surveyId, responses);
    }

    return this.buildAggregatedResults(responses);
  }

  private async loadSurveyResponses(surveyId: string): Promise<StoredSurveyResponse[]> {
    // Survey responses are persisted alongside reviews; load them for the survey.
    const reviews = await this.reviewRepo.find({ where: { courseId: surveyId } });

    return reviews.map((review) => ({
      userId: review.userId,
      answers: [
        {
          questionId: 'rating',
          option: String(review.rating),
        },
      ],
    }));
  }

  private buildAggregatedResults(responses: StoredSurveyResponse[]): AggregatedSurveyResults {
    const perQuestion = new Map<string, Map<string, number>>();

    for (const response of responses) {
      for (const answer of response.answers) {
        let optionCounts = perQuestion.get(answer.questionId);
        if (!optionCounts) {
          optionCounts = new Map<string, number>();
          perQuestion.set(answer.questionId, optionCounts);
        }
        optionCounts.set(answer.option, (optionCounts.get(answer.option) ?? 0) + 1);
      }
    }

    const questions: AggregatedQuestionResult[] = [];

    for (const [questionId, optionCounts] of perQuestion.entries()) {
      const total = Array.from(optionCounts.values()).reduce((sum, count) => sum + count, 0);
      const answers: AggregatedAnswerOption[] = Array.from(optionCounts.entries()).map(
        ([option, count]) => ({
          option,
          count,
          percentage: total === 0 ? 0 : Number(((count / total) * 100).toFixed(2)),
        })
      );
      questions.push({ questionId, answers });
    }

    return { format: 'aggregated', questions };
  }

  private buildRawResults(
    surveyId: string,
    responses: StoredSurveyResponse[]
  ): RawSurveyResults {
    return {
      format: 'raw',
      responses: responses.map((response) => ({
        anonymousId: this.anonymiseUserId(response.userId, surveyId),
        answers: response.answers.map((answer) => ({
          questionId: answer.questionId,
          option: answer.option,
        })),
      })),
    };
  }

  private anonymiseUserId(userId: string, surveyId: string): string {
    const salt = this.configService.get<string>('SURVEY_ANON_SALT') ?? '';
    return createHash('sha256').update(`${userId}${surveyId}${salt}`).digest('hex');
  }

  private isUniqueViolation(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) {
      return false;
    }
    const driverError = (error as QueryFailedError & { driverError?: { code?: string } })
      .driverError;
    return driverError?.code === '23505';
  }

  private async ensureCourseExists(courseId: string) {
    const course = await this.courseRepo.findOne({
      where: { id: courseId, isDeleted: false },
    });

    if (!course) {
      throw new NotFoundException('Course not found');
    }
  }
}
