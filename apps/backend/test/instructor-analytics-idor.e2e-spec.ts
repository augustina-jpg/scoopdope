import { ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { VideoEvent } from '../src/analytics/video-event.entity';
import { JwtAuthGuard } from '../src/auth/jwt-auth.guard';
import { Course } from '../src/courses/course.entity';
import { InstructorAssignmentService } from '../src/courses/instructor-assignment.service';
import { Lesson } from '../src/courses/lesson.entity';
import { Enrollment } from '../src/enrollments/enrollment.entity';
import { InstructorAnalyticsController } from '../src/instructor-analytics/instructor-analytics.controller';
import { InstructorAnalyticsService } from '../src/instructor-analytics/instructor-analytics.service';
import { Progress } from '../src/progress/progress.entity';
import { StudySession } from '../src/study-sessions/study-session.entity';

// Entities are only used as injection tokens here, so stub the ones that pull in
// the wider entity graph; no database is involved.
jest.mock('../src/users/user.entity', () => ({ User: class User {} }));
jest.mock('../src/courses/course.entity', () => ({ Course: class Course {} }));
jest.mock('../src/courses/lesson.entity', () => ({ Lesson: class Lesson {} }));

const INSTRUCTOR_A = '11111111-1111-4111-8111-111111111111';
const INSTRUCTOR_B = '22222222-2222-4222-8222-222222222222';
const COURSE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COURSE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const COURSE_OWNERS: Record<string, string> = {
  [COURSE_A]: INSTRUCTOR_A,
  [COURSE_B]: INSTRUCTOR_B,
};

/** Bearer token -> session, standing in for passport-jwt's verified claims. */
const SESSIONS: Record<string, { id?: string; role: string }> = {
  'token-a': { id: INSTRUCTOR_A, role: 'instructor' },
  'token-admin': { id: '33333333-3333-4333-8333-333333333333', role: 'admin' },
  'token-student': { id: '44444444-4444-4444-8444-444444444444', role: 'student' },
  'token-no-id': { role: 'instructor' },
};

/**
 * Query builder that records bound parameters and resolves course ownership
 * from COURSE_OWNERS, so the service's real scoping logic decides the outcome.
 */
function createQueryBuilder() {
  const params: Record<string, any> = {};
  const ownedCourses = () =>
    Object.keys(COURSE_OWNERS).filter(
      (id) =>
        COURSE_OWNERS[id] === params.instructorId &&
        (!params.courseId || params.courseId === id),
    );
  const qb: any = {
    getRawMany: async () =>
      'instructorId' in params
        ? ownedCourses().map((id) => ({ id, courseId: id }))
        : [],
    getRawOne: async () => {
      if (!('instructorId' in params)) return { count: '0' };
      const [id] = ownedCourses();
      return id ? { id, count: '1' } : undefined;
    },
    getCount: async () => 0,
    getMany: async () => [],
  };
  for (const method of ['where', 'andWhere']) {
    qb[method] = (_sql: string, bound?: object) => {
      Object.assign(params, bound);
      return qb;
    };
  }
  for (const method of ['select', 'addSelect', 'innerJoin', 'groupBy', 'orderBy', 'limit']) {
    qb[method] = () => qb;
  }
  return qb;
}

describe('Instructor analytics IDOR protection (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const repo = {
      createQueryBuilder,
      find: async () => [],
      findByIds: async (ids: string[]) => ids.map((id) => ({ id, title: id })),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [InstructorAnalyticsController],
      providers: [
        InstructorAnalyticsService,
        ...[Enrollment, Progress, Lesson, Course, StudySession, VideoEvent].map(
          (entity) => ({ provide: getRepositoryToken(entity), useValue: repo }),
        ),
        {
          provide: CACHE_MANAGER,
          useValue: { get: async () => undefined, set: async () => undefined },
        },
        {
          provide: InstructorAssignmentService,
          useValue: { getRevenueShare: async () => 70 },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest();
          const token = req.headers.authorization?.replace('Bearer ', '');
          if (!SESSIONS[token]) throw new UnauthorizedException();
          req.user = SESSIONS[token];
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (path: string, token = 'token-a') =>
    request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);

  describe.each([
    '/v1/instructor/analytics',
    '/v1/instructor-analytics/summary',
    '/v1/instructor-analytics/live',
  ])('%s', (path) => {
    it("returns 403 when instructor A requests instructor B's analytics", async () => {
      const res = await get(`${path}?instructorId=${INSTRUCTOR_B}`).expect(403);
      expect(JSON.stringify(res.body)).not.toContain(COURSE_B);
    });

    it("returns 403 when B's id is hidden among repeated parameters", () =>
      get(`${path}?instructorId=${INSTRUCTOR_A}&instructorId=${INSTRUCTOR_B}`).expect(403));

    it('does not let an admin switch identity through the query string', () =>
      get(`${path}?instructorId=${INSTRUCTOR_B}`, 'token-admin').expect(403));

    it("returns only the caller's own courses", async () => {
      const res = await get(path).expect(200);
      const body = JSON.stringify(res.body);
      expect(body).toContain(COURSE_A);
      expect(body).not.toContain(COURSE_B);
    });

    it('rejects students and anonymous callers', async () => {
      await get(path, 'token-student').expect(403);
      await request(app.getHttpServer()).get(path).expect(401);
    });
  });

  describe.each(['', '/video-heatmap'])('/v1/courses/:id/instructor-analytics%s', (suffix) => {
    const url = (courseId: string) => `/v1/courses/${courseId}/instructor-analytics${suffix}`;

    it("returns 403 for another instructor's course", () => get(url(COURSE_B)).expect(403));

    it('returns 403 when the session carries no user id', () =>
      get(url(COURSE_B), 'token-no-id').expect(403));

    it("returns 200 for the caller's own course", () => get(url(COURSE_A)).expect(200));

    it('returns 200 for an admin', () => get(url(COURSE_B), 'token-admin').expect(200));
  });
});
