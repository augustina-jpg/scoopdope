import {
  Module,
  MiddlewareConsumer,
  NestModule,
  OnApplicationShutdown,
  OnApplicationBootstrap,
  Injectable,
} from '@nestjs/common';
import { TypeOrmModule, InjectDataSource } from '@nestjs/typeorm';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CacheModule } from '@nestjs/cache-manager';
import { APP_FILTER, APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { json, urlencoded } from 'express';
import { DataSource } from 'typeorm';

// ── Entities ────────────────────────────────────────────────────────────────────

import { User } from './users/user.entity';
import { Course } from './courses/course.entity';
import { Enrollment } from './enrollments/enrollment.entity';
import { Certificate } from './certificates/certificate.entity';
import { Bundle } from './bundles/bundle.entity';
import { BundleCourse } from './bundles/bundle-course.entity';
import { Payment } from './payments/payment.entity';
import { SupportTicketAttachment } from './support-tickets/support-ticket-attachment.entity';
import { Question } from './qa/question.entity';
import { Answer } from './qa/answer.entity';
import { QuestionUpvote } from './qa/question-upvote.entity';
import { DeadLetterJob } from './dlq/dead-letter-job.entity';
import { Job } from './jobs/job.entity';

// ── Modules ─────────────────────────────────────────────────────────────────────

import { UsersModule } from './users/users.module';
import { UserErasureModule } from './users/user-erasure.module';
import { AuthModule } from './auth/auth.module';
import { CoursesModule } from './courses/courses.module';
import { EnrollmentsModule } from './enrollments/enrollments.module';
import { CertificatesModule } from './certificates/certificates.module';
import { ApiVersionModule } from './common/versioning';
import { ChangelogModule } from './changelog/changelog.module';
import { PayoutsModule } from './payouts/payouts.module';
import { InstructorApplicationsModule } from './instructor-applications/instructor-applications.module';
import { AssignmentsModule } from './assignments/assignments.module';
import { StreaksModule } from './streaks/streaks.module';
import { StudySessionsModule } from './study-sessions/study-sessions.module';
import { BundlesModule } from './bundles/bundles.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { LiveSessionsModule } from './live-sessions/live-sessions.module';
import { PaymentsModule } from './payments/payments.module';
import { RewardsModule } from './rewards/rewards.module';
import { BadgesModule } from './badges/badges.module';
import { SupportTicketsModule } from './support-tickets/support-tickets.module';
import { QaModule } from './qa/qa.module';
import { HealthModule } from './health/health.module';
import { MessagesModule } from './messages/messages.module';
import { DlqModule } from './dlq/dlq.module';
import * as redisStore from 'cache-manager-redis-store';
import configuration from './config/configuration';
import { validationSchema } from './config/validation.schema';

import { RateLimitModule } from './rate-limit/rate-limit.module';
import { UserRateLimitGuard } from './rate-limit/user-rate-limit.guard';
import { DifferentiatedRateLimitGuard } from './rate-limit/differentiated-rate-limit.guard';
import { AccessControlModule } from './access-control/access-control.module';
import { BatchModule } from './batch/batch.module';
import { ImportExportModule } from './import-export/import-export.module';
import { ScormModule } from './import-export/scorm/scorm.module';
import { CollaborationModule } from './collaboration/collaboration.module';
import { StudyGroupsModule } from './study-groups/study-groups.module';
import { JobsModule } from './jobs/jobs.module';
import { AuthLoggerMiddleware } from './auth/auth-logger.middleware';
import { CsrfMiddleware } from './common/middleware/csrf.middleware';
import { EtagMiddleware } from './common/middleware/etag.middleware';
import { IpAllowlistGuard } from './common/guards/ip-allowlist.guard';
import { ContractTtlService } from './common/services/contract-ttl.service';

// Global request body size limit (1MB) applied to all routes.
const BODY_SIZE_LIMIT = '1mb';

// Bounded shutdown timeout so the process cannot hang indefinitely.
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Minimum length (in characters) required for the JWT signing secret.
const JWT_SECRET_MIN_LENGTH = 32;

// Known weak/default placeholders that must never be used in any environment.
const WEAK_JWT_SECRETS = new Set(['changeme', 'secret', 'jwt_secret', 'default']);

export const JWT_SECRET_ERROR_MESSAGE =
  'JWT_SECRET must be at least 32 characters and not a default value. Run: openssl rand -hex 32';

/**
 * Validates that the configured JWT secret is strong enough to be used.
 * Throws an Error describing how to generate a strong secret otherwise.
 */
export function assertStrongJwtSecret(jwtSecret: string | undefined | null): void {
  if (
    !jwtSecret ||
    jwtSecret.trim().length < JWT_SECRET_MIN_LENGTH ||
    WEAK_JWT_SECRETS.has(jwtSecret.trim().toLowerCase())
  ) {
    throw new Error(JWT_SECRET_ERROR_MESSAGE);
  }
}

@Injectable()
export class GracefulShutdownService implements OnApplicationShutdown {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async onApplicationShutdown(signal?: string): Promise<void> {
    // Stop accepting new connections and let in-flight requests drain.
    // NestJS closes the HTTP server before invoking this hook; here we
    // release downstream resources (DB pool) with a bounded timeout.
    const timeout = new Promise<void>((resolve) =>
      setTimeout(resolve, SHUTDOWN_TIMEOUT_MS),
    );

    const closeResources = (async () => {
      if (this.dataSource?.isInitialized) {
        await this.dataSource.destroy();
      }
    })();

    await Promise.race([closeResources, timeout]);
  }
}

@Module({
  imports: [
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema,
      validationOptions: {
        allowUnknown: true,
        abortEarly: false,
      },
    }),
    CacheModule.register({
      isGlobal: true,
      store: redisStore,
      host: process.env.REDIS_HOST || 'localhost',
      port: process.env.REDIS_PORT || 6379,
    }),
    TypeOrmModule.forRootAsync({
      useFactory: async (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get('database.host'),
        port: configService.get('database.port'),
        username: configService.get('database.username'),
        password: configService.get('database.password'),
        database: configService.get('database.name'),
        entities: [
          User,
          Course,
          Enrollment,
          Certificate,
          Bundle,
          BundleCourse,
          Payment,
          SupportTicketAttachment,
          Question,
          Answer,
          QuestionUpvote,
          DeadLetterJob,
          Job,
        ],
        synchronize: configService.get('environment') !== 'production',
        logging: configService.get('environment') !== 'production',
      }),
      inject: [ConfigService],
    }),
    UsersModule,
    UserErasureModule,
    AuthModule,
    CoursesModule,
    EnrollmentsModule,
    CertificatesModule,
    PayoutsModule,
    InstructorApplicationsModule,
    HealthModule,
    MetricsModule,
    KycModule,
    RecommendationsModule,
    EmailModule,
    AnalyticsModule,
    WebhooksModule,
    ModerationModule,
    ImportExportModule,
    ScormModule,
    SearchModule,
    BatchModule,
    ApiUsageModule,
    QuizzesModule,
    CohortsModule,
    CdnModule,
    AccessControlModule,
    CollaborationModule,
    StudyGroupsModule,
    RateLimitModule,
    AuditModule,
    DownloadsModule,
    QaModule,
    AnnouncementsModule,
    AssignmentsModule,
    StreaksModule,
    StudySessionsModule,
    BundlesModule,
    SubscriptionsModule,
    LiveSessionsModule,
    PaymentsModule,
    RewardsModule,
    BadgesModule,
    SupportTicketsModule,
    MessagesModule,
    DlqModule,
    JobsModule,
    ApiVersionModule,
    MonitoringModule,
    ApiDocsModule,
    ChangelogModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: UserRateLimitGuard,
    },
    {
      provide: APP_GUARD,
      useClass: DifferentiatedRateLimitGuard,
    },
    IpAllowlistGuard,
    GracefulShutdownService,
    ContractTtlService,
  ],
  exports: [UserErasureModule],
})
export class AppModule implements NestModule, OnApplicationBootstrap {
  constructor(private readonly configService: ConfigService) {}

  onApplicationBootstrap(): void {
    assertStrongJwtSecret(this.configService.get<string>('JWT_SECRET'));
  }

  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(
        json({ limit: BODY_SIZE_LIMIT }),
        urlencoded({ limit: BODY_SIZE_LIMIT, extended: true }),
        AuthLoggerMiddleware,
        CsrfMiddleware,
        EtagMiddleware,
      )
      .forRoutes('*');
  }
}