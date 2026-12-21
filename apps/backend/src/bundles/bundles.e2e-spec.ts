import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as request from 'supertest';
import { AppModule } from '../app.module';
import { Course } from '../courses/entities/course.entity';
import { Enrollment } from '../enrollments/entities/enrollment.entity';
import { User } from '../users/entities/user.entity';
import { Bundle } from './entities/bundle.entity';
import { BundleCourse } from './entities/bundle-course.entity';
import { PaymentService } from '../payments/payments.service';

describe('Bundles (e2e)', () => {
  let app: INestApplication;
  let userRepository: Repository<User>;
  let courseRepository: Repository<Course>;
  let enrollmentRepository: Repository<Enrollment>;
  let bundleRepository: Repository<Bundle>;
  let bundleCourseRepository: Repository<BundleCourse>;
  let paymentService: jest.Mocked<PaymentService>;

  let instructor: User;
  let student: User;
  let courses: Course[];
  let instructorToken: string;
  let studentToken: string;

  const mockPaymentIntentId = 'pi_test_bundle_12345';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PaymentService)
      .useValue({
        createBundlePaymentIntent: jest.fn(),
        constructWebhookEvent: jest.fn(),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    userRepository = moduleFixture.get(getRepositoryToken(User));
    courseRepository = moduleFixture.get(getRepositoryToken(Course));
    enrollmentRepository = moduleFixture.get(getRepositoryToken(Enrollment));
    bundleRepository = moduleFixture.get(getRepositoryToken(Bundle));
    bundleCourseRepository = moduleFixture.get(
      getRepositoryToken(BundleCourse),
    );
    paymentService = moduleFixture.get(PaymentService);

    // Clean up any leftover data from previous runs
    await bundleCourseRepository.delete({});
    await bundleRepository.delete({});
    await enrollmentRepository.delete({});
    await courseRepository.delete({});
    await userRepository.delete({});

    // Seed instructor
    instructor = await userRepository.save(
      userRepository.create({
        email: 'instructor-bundle-e2e@example.com',
        name: 'Bundle Instructor',
        role: 'instructor',
        passwordHash: 'hashed-password-placeholder',
      }),
    );

    // Seed student
    student = await userRepository.save(
      userRepository.create({
        email: 'student-bundle-e2e@example.com',
        name: 'Bundle Student',
        role: 'student',
        passwordHash: 'hashed-password-placeholder',
      }),
    );

    // Seed 3 courses owned by the instructor
    courses = [];
    for (let i = 1; i <= 3; i++) {
      const course = await courseRepository.save(
        courseRepository.create({
          title: `Bundle E2E Course ${i}`,
          description: `Course ${i} for bundle e2e test`,
          price: 10000, // $100.00 in cents
          instructorId: instructor.id,
          published: true,
        }),
      );
      courses.push(course);
    }

    // Obtain auth tokens via login endpoint
    const instructorLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: instructor.email,
        password: 'hashed-password-placeholder',
      });
    instructorToken =
      instructorLogin.body.accessToken ?? instructorLogin.body.token;

    const studentLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: student.email,
        password: 'hashed-password-placeholder',
      });
    studentToken = studentLogin.body.accessToken ?? studentLogin.body.token;
  });

  afterAll(async () => {
    await bundleCourseRepository.delete({});
    await bundleRepository.delete({});
    await enrollmentRepository.delete({});
    await courseRepository.delete({});
    await userRepository.delete({});
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('POST /api/v1/bundles', () => {
    it('rejects a bundle price greater than or equal to the sum of course prices with 400', async () => {
      const courseIds = courses.map((c) => c.id);
      const sumOfPrices = courses.reduce((sum, c) => sum + c.price, 0);

      // Equal to sum -> invalid
      const equalResponse = await request(app.getHttpServer())
        .post('/api/v1/bundles')
        .set('Authorization', `Bearer ${instructorToken}`)
        .send({
          title: 'Invalid Bundle (equal)',
          description: 'Should be rejected',
          courseIds,
          bundlePrice: sumOfPrices,
        });

      expect(equalResponse.status).toBe(400);

      // Greater than sum -> invalid
      const greaterResponse = await request(app.getHttpServer())
        .post('/api/v1/bundles')
        .set('Authorization', `Bearer ${instructorToken}`)
        .send({
          title: 'Invalid Bundle (greater)',
          description: 'Should be rejected',
          courseIds,
          bundlePrice: sumOfPrices + 1000,
        });

      expect(greaterResponse.status).toBe(400);

      // Ensure no bundle was persisted
      const bundles = await bundleRepository.find();
      expect(bundles).toHaveLength(0);
    });

    it('rejects a bundle with fewer than 2 courses with 400', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/bundles')
        .set('Authorization', `Bearer ${instructorToken}`)
        .send({
          title: 'Too Small Bundle',
          description: 'Only one course',
          courseIds: [courses[0].id],
          bundlePrice: 5000,
        });

      expect(response.status).toBe(400);
    });
  });

  describe('Bundle happy path', () => {
    let bundleId: string;

    it('allows an instructor to create a valid bundle', async () => {
      const courseIds = courses.map((c) => c.id);
      const sumOfPrices = courses.reduce((sum, c) => sum + c.price, 0);
      const bundlePrice = sumOfPrices - 5000; // $50 discount

      const response = await request(app.getHttpServer())
        .post('/api/v1/bundles')
        .set('Authorization', `Bearer ${instructorToken}`)
        .send({
          title: 'Complete Learning Path',
          description: 'All three courses at a discount',
          courseIds,
          bundlePrice,
        });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        title: 'Complete Learning Path',
        bundlePrice,
      });
      expect(response.body.id).toBeDefined();

      bundleId = response.body.id;

      // Verify bundle persisted with all courses
      const bundle = await bundleRepository.findOne({
        where: { id: bundleId },
        relations: ['bundleCourses'],
      });
      expect(bundle).toBeDefined();
      expect(bundle.bundleCourses).toHaveLength(courses.length);
    });

    it('creates a Stripe PaymentIntent for the bundle price', async () => {
      const bundle = await bundleRepository.findOne({
        where: { id: bundleId },
      });
      expect(bundle).toBeDefined();

      paymentService.createBundlePaymentIntent.mockResolvedValue({
        id: mockPaymentIntentId,
        clientSecret: 'test-client-secret-placeholder',
        amount: bundle.bundlePrice,
        currency: 'usd',
      } as any);

      const response = await request(app.getHttpServer())
        .post('/api/v1/payments/bundle')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ bundleId });

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        paymentIntentId: mockPaymentIntentId,
        clientSecret: 'test-client-secret-placeholder',
      });

      expect(paymentService.createBundlePaymentIntent).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: bundle.bundlePrice,
          bundleId,
          userId: student.id,
        }),
      );
    });

    it('enrolls the student in all bundle courses when payment_intent.succeeded webhook fires', async () => {
      const webhookEvent = {
        id: 'evt_test_bundle_succeeded',
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: mockPaymentIntentId,
            amount: 25000,
            currency: 'usd',
            metadata: {
              bundleId,
              userId: student.id,
            },
          },
        },
      };

      paymentService.constructWebhookEvent.mockReturnValue(webhookEvent as any);

      const response = await request(app.getHttpServer())
        .post('/api/v1/payments/webhook')
        .set('stripe-signature', 'test-signature-placeholder')
        .send(webhookEvent);

      expect([200, 201]).toContain(response.status);

      // Assert the student has an Enrollment row for every course in the bundle
      const enrollments = await enrollmentRepository.find({
        where: { userId: student.id },
      });

      const enrolledCourseIds = enrollments.map((e) => e.courseId);
      for (const course of courses) {
        expect(enrolledCourseIds).toContain(course.id);
      }
      expect(enrollments).toHaveLength(courses.length);
    });

    it('rolls back all enrollments if one enrollment fails', async () => {
      // Create a second student to test atomicity
      const student2 = await userRepository.save(
        userRepository.create({
          email: 'student-bundle-rollback-e2e@example.com',
          name: 'Rollback Student',
          role: 'student',
          passwordHash: 'hashed-password-placeholder',
        }),
      );

      const student2Login = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: student2.email,
          password: 'hashed-password-placeholder',
        });
      const student2Token =
        student2Login.body.accessToken ?? student2Login.body.token;

      const bundle = await bundleRepository.findOne({
        where: { id: bundleId },
      });

      const paymentIntentId2 = 'pi_test_bundle_rollback_67890';

      paymentService.createBundlePaymentIntent.mockResolvedValue({
        id: paymentIntentId2,
        clientSecret: 'test-client-secret-placeholder-2',
        amount: bundle.bundlePrice,
        currency: 'usd',
      } as any);

      await request(app.getHttpServer())
        .post('/api/v1/payments/bundle')
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ bundleId });

      // Simulate a failure during enrollment by spying on the repository save
      const originalSave = enrollmentRepository.save.bind(enrollmentRepository);
      let callCount = 0;
      const saveSpy = jest
        .spyOn(enrollmentRepository, 'save')
        .mockImplementation(async (...args: any[]) => {
          callCount++;
          if (callCount === 2) {
            throw new Error('Simulated enrollment failure');
          }
          return originalSave(...(args as [any]));
        });

      const webhookEvent = {
        id: 'evt_test_bundle_rollback',
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: paymentIntentId2,
            amount: bundle.bundlePrice,
            currency: 'usd',
            metadata: {
              bundleId,
              userId: student2.id,
            },
          },
        },
      };

      paymentService.constructWebhookEvent.mockReturnValue(webhookEvent as any);

      await request(app.getHttpServer())
        .post('/api/v1/payments/webhook')
        .set('stripe-signature', 'test-signature-placeholder')
        .send(webhookEvent);

      saveSpy.mockRestore();

      // Assert no enrollments were persisted for student2 (rollback)
      const student2Enrollments = await enrollmentRepository.find({
        where: { userId: student2.id },
      });
      expect(student2Enrollments).toHaveLength(0);
    });
  });
});