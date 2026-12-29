import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, In, IsNull } from 'typeorm';
import { Bundle } from './bundle.entity';
import { BundleEnrollment } from './bundle-enrollment.entity';
import { Course } from '../courses/course.entity';
import { Enrollment } from '../enrollments/enrollment.entity';
import { CreateBundleDto } from './dto/create-bundle.dto';
import { UpdateBundleDto } from './dto/update-bundle.dto';
import { EnrollmentsService } from '../enrollments/enrollments.service';
import { StellarService } from '../stellar/stellar.service';
import { CredentialsService } from '../credentials/credentials.service';
import { UsersService } from '../users/users.service';

const MIN_BUNDLE_COURSES = 2;
const MAX_BUNDLE_COURSES = 10;

@Injectable()
export class BundlesService {
  constructor(
    @InjectRepository(Bundle)
    private bundleRepo: Repository<Bundle>,
    @InjectRepository(BundleEnrollment)
    private bundleEnrollmentRepo: Repository<BundleEnrollment>,
    @InjectRepository(Course)
    private courseRepo: Repository<Course>,
    private dataSource: DataSource,
    private enrollmentsService: EnrollmentsService,
    private stellarService: StellarService,
    private credentialsService: CredentialsService,
    private usersService: UsersService,
  ) {}

  async findAll(publishedOnly = true) {
    const where = publishedOnly ? { isPublished: true } : {};
    return this.bundleRepo.find({
      where,
      relations: ['courses'],
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string) {
    const bundle = await this.bundleRepo.findOne({
      where: { id },
      relations: ['courses'],
    });
    if (!bundle) throw new NotFoundException('Bundle not found');
    return bundle;
  }

  async create(dto: CreateBundleDto, instructorId?: string) {
    const uniqueCourseIds = Array.from(new Set(dto.courseIds ?? []));
    if (uniqueCourseIds.length !== (dto.courseIds ?? []).length) {
      throw new BadRequestException('courseIds must not contain duplicates');
    }
    if (uniqueCourseIds.length < MIN_BUNDLE_COURSES || uniqueCourseIds.length > MAX_BUNDLE_COURSES) {
      throw new BadRequestException(
        `A bundle must contain between ${MIN_BUNDLE_COURSES} and ${MAX_BUNDLE_COURSES} courses`,
      );
    }

    const courses = await this.courseRepo.findBy({ id: In(uniqueCourseIds) });
    if (courses.length !== uniqueCourseIds.length) {
      throw new BadRequestException('One or more courses not found');
    }

    const ownerId = instructorId ?? dto.instructorId;
    if (ownerId && courses.some((course) => course.instructorId !== ownerId)) {
      throw new BadRequestException('All courses in a bundle must be owned by the requesting instructor');
    }

    const totalPrice = courses.reduce((sum, course) => sum + Number(course.price ?? 0), 0);
    const bundlePrice = Number(dto.bundlePrice);
    if (!Number.isFinite(bundlePrice) || bundlePrice < 0) {
      throw new BadRequestException('bundlePrice must be a valid non-negative number');
    }
    if (bundlePrice >= totalPrice) {
      throw new BadRequestException('Bundle price must be less than the sum of individual course prices');
    }

    const bundle = this.bundleRepo.create({
      ...dto,
      courseIds: uniqueCourseIds,
      price: totalPrice,
      bundlePrice,
      courses,
    });

    return this.bundleRepo.save(bundle);
  }

  async update(id: string, dto: UpdateBundleDto) {
    const bundle = await this.findOne(id);

    if (dto.courseIds) {
      const courses = await this.courseRepo.findBy({ id: In(dto.courseIds) });
      if (courses.length !== dto.courseIds.length) {
        throw new BadRequestException('One or more courses not found');
      }
      bundle.courses = courses;
    }

    Object.assign(bundle, {
      ...dto,
      courseIds: undefined, // remove from dto to avoid typeorm error
    });

    return this.bundleRepo.save(bundle);
  }

  async delete(id: string) {
    const bundle = await this.findOne(id);
    await this.bundleRepo.remove(bundle);
  }

  async createBundlePaymentIntent(userId: string, bundleId: string) {
    const bundle = await this.findOne(bundleId);
    if (!bundle.isPublished) throw new BadRequestException('Bundle is not available for purchase');

    const existing = await this.bundleEnrollmentRepo.findOne({ where: { userId, bundleId } });
    if (existing) throw new ConflictException('Already purchased this bundle');

    const amount = Number(bundle.bundlePrice ?? bundle.price);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Bundle has no valid price');
    }

    const paymentIntent = await this.stellarService.createPaymentIntent({
      amount,
      currency: 'usd',
      metadata: {
        type: 'bundle',
        bundleId,
        userId,
      },
    });

    return paymentIntent;
  }

  async enrollInBundleCourses(userId: string, bundleId: string) {
    const bundle = await this.findOne(bundleId);
    if (!bundle.isPublished) throw new BadRequestException('Bundle is not available for purchase');

    return this.dataSource.transaction(async (manager) => {
      const bundleEnrollmentRepo = manager.getRepository(BundleEnrollment);
      const enrollmentRepo = manager.getRepository(Enrollment);

      let bundleEnrollment = await bundleEnrollmentRepo.findOne({ where: { userId, bundleId } });
      if (!bundleEnrollment) {
        bundleEnrollment = await bundleEnrollmentRepo.save(
          bundleEnrollmentRepo.create({ userId, bundleId }),
        );
      }

      for (const course of bundle.courses) {
        const existingCourseEnrollment = await enrollmentRepo.findOne({
          where: { userId, courseId: course.id },
        });
        if (existingCourseEnrollment) continue;

        await enrollmentRepo.save(
          enrollmentRepo.create({
            userId,
            courseId: course.id,
          }),
        );
      }

      return bundleEnrollment;
    });
  }

  async purchase(userId: string, bundleId: string) {
    const bundle = await this.findOne(bundleId);
    if (!bundle.isPublished) throw new BadRequestException('Bundle is not available for purchase');

    const existing = await this.bundleEnrollmentRepo.findOne({ where: { userId, bundleId } });
    if (existing) throw new ConflictException('Already purchased this bundle');

    return this.enrollInBundleCourses(userId, bundleId);
  }

  async getEnrollments(userId: string) {
    return this.bundleEnrollmentRepo.find({
      where: { userId },
      relations: ['bundle', 'bundle.courses'],
    });
  }

  async updateProgress(userId: string, courseId: string) {
    // Check if this course belongs to any bundles the user is enrolled in
    const bundleEnrollments = await this.bundleEnrollmentRepo.find({
      where: { userId, completedAt: IsNull() },
      relations: ['bundle', 'bundle.courses'],
    });
    const userEnrollments = bundleEnrollments.length
      ? await this.enrollmentsService.findByUser(userId)
      : [];
    let user: Awaited<ReturnType<UsersService['findById']>> | undefined;

    for (const enrollment of bundleEnrollments) {
      const isCourseInBundle = enrollment.bundle.courses.some((c) => c.id === courseId);
      if (isCourseInBundle) {
        // Check if ALL courses in this bundle are completed
        const courseIds = enrollment.bundle.courses.map((c) => c.id);
        const bundleCoursesEnrollments = userEnrollments.filter((e) => courseIds.includes(e.courseId));
        const allCompleted = bundleCoursesEnrollments.length === courseIds.length && 
                             bundleCoursesEnrollments.every((e) => e.completedAt !== null);

        if (allCompleted) {
          enrollment.completedAt = new Date();
          await this.bundleEnrollmentRepo.save(enrollment);
          
          // Issue bundle completion certificate
          user ??= await this.usersService.findById(userId);
          if (user?.stellarPublicKey) {
            await this.credentialsService.issueBundle(userId, enrollment.bundleId, user.stellarPublicKey);
          }
        }
      }
    }
  }
}
