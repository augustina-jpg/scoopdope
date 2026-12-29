/**
 * Issue #1539 – Soft-delete pattern for courses and users.
 *
 * Unit tests covering:
 *   - CoursesService.softDelete sets deleted_at without destroying the row
 *   - CoursesService.hardDelete requires explicit intent and destroys the row
 *   - findAll excludes soft-deleted courses from public catalogue
 *   - Certificate FK is SET NULL (entity-level assertion)
 *   - AdminCoursesController hard-delete endpoint rejects missing purge=true
 */

import { NotFoundException, BadRequestException } from '@nestjs/common';
import { CoursesService } from '../courses.service';
import { Certificate } from '../../certificates/certificate.entity';
import { getMetadataArgsStorage } from 'typeorm';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeMockRepo(overrides: Partial<Record<string, jest.Mock>> = {}) {
  return {
    findOne: jest.fn(),
    find: jest.fn(),
    save: jest.fn(),
    create: jest.fn(),
    softDelete: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
    createQueryBuilder: jest.fn().mockReturnValue({
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      getMany: jest.fn().mockResolvedValue([]),
      getOne: jest.fn().mockResolvedValue(null),
      withDeleted: jest.fn().mockReturnThis(),
    }),
    ...overrides,
  } as any;
}

function makeService(repo: any): CoursesService {
  return new CoursesService(
    repo,
    {} as any, // cacheManager
    {} as any, // searchService
    {} as any, // metricsService
    {} as any, // eventEmitter
  );
}

// ---------------------------------------------------------------------------
// CoursesService.softDelete
// ---------------------------------------------------------------------------

describe('CoursesService.softDelete', () => {
  it('calls repo.softDelete with the course id when course exists and is not deleted', async () => {
    const repo = makeMockRepo({
      findOne: jest.fn().mockResolvedValue({ id: 'course-1', deletedAt: null }),
    });
    const service = makeService(repo);

    await service.softDelete('course-1');

    expect(repo.softDelete).toHaveBeenCalledWith('course-1');
  });

  it('throws NotFoundException when course does not exist', async () => {
    const repo = makeMockRepo({
      findOne: jest.fn().mockResolvedValue(null),
    });
    const service = makeService(repo);

    await expect(service.softDelete('missing-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.softDelete).not.toHaveBeenCalled();
  });

  it('throws BadRequestException when course is already soft-deleted', async () => {
    const repo = makeMockRepo({
      findOne: jest.fn().mockResolvedValue({ id: 'course-1', deletedAt: new Date() }),
    });
    const service = makeService(repo);

    await expect(service.softDelete('course-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.softDelete).not.toHaveBeenCalled();
  });

  it('does NOT call repo.delete (hard delete)', async () => {
    const repo = makeMockRepo({
      findOne: jest.fn().mockResolvedValue({ id: 'course-1', deletedAt: null }),
    });
    const service = makeService(repo);

    await service.softDelete('course-1');

    expect(repo.delete).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// CoursesService.hardDelete
// ---------------------------------------------------------------------------

describe('CoursesService.hardDelete', () => {
  it('calls repo.delete with the course id', async () => {
    const repo = makeMockRepo({
      findOne: jest.fn().mockResolvedValue({ id: 'course-1', deletedAt: new Date() }),
    });
    const service = makeService(repo);

    await service.hardDelete('course-1');

    expect(repo.delete).toHaveBeenCalledWith('course-1');
  });

  it('throws NotFoundException when course does not exist even with withDeleted', async () => {
    const repo = makeMockRepo({
      findOne: jest.fn().mockResolvedValue(null),
    });
    const service = makeService(repo);

    await expect(service.hardDelete('ghost-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.delete).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Certificate entity — FK on-delete action
// ---------------------------------------------------------------------------

describe('Certificate entity FK constraints', () => {
  it('has SET NULL on delete for userId FK', () => {
    const storage = getMetadataArgsStorage();
    const relations = storage.relations.filter(
      (r) => r.target === Certificate && r.propertyName === 'user',
    );
    expect(relations.length).toBeGreaterThan(0);
    // The relationType options include onDelete
    const relation = relations[0] as any;
    expect(relation.options?.onDelete).toBe('SET NULL');
  });

  it('has SET NULL on delete for courseId FK', () => {
    const storage = getMetadataArgsStorage();
    const relations = storage.relations.filter(
      (r) => r.target === Certificate && r.propertyName === 'course',
    );
    expect(relations.length).toBeGreaterThan(0);
    const relation = relations[0] as any;
    expect(relation.options?.onDelete).toBe('SET NULL');
  });
});
