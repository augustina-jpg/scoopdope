import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, FindOptionsWhere, MoreThanOrEqual, LessThanOrEqual } from 'typeorm';
import { AuditLog } from './entities/audit-log.entity';

export type AuditAction = 'create' | 'update' | 'delete';

export interface AuditEntry {
  id: string;
  actor: string;
  action: AuditAction;
  resource: string;
  resourceId: string;
  timestamp: string;
  ipAddress?: string;
  metadata?: Record<string, unknown>;
}

export interface LogOptions {
  resourceType?: string;
  resourceId?: string;
  changes?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

export interface AuditLogFilters {
  userId?: string;
  action?: string;
  resourceType?: string;
  resourceId?: string;
  startDate?: Date | string;
  endDate?: Date | string;
  page?: number;
  limit?: number;
}

export interface PaginatedAuditLogs {
  data: AuditLog[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepository: Repository<AuditLog>,
  ) {}

  async log(
    action: string,
    userId: string,
    success: boolean,
    options: LogOptions = {},
  ): Promise<AuditLog> {
    const entry = this.auditLogRepository.create({
      actor: userId,
      action,
      success,
      resourceType: options.resourceType,
      resourceId: options.resourceId,
      changes: options.changes,
      metadata: options.metadata,
      ipAddress: options.ipAddress,
      userAgent: options.userAgent,
      timestamp: new Date(),
    });

    const saved = await this.auditLogRepository.save(entry);

    this.logger.log(
      `audit: ${saved.actor} ${saved.action}` +
        (saved.resourceType ? ` ${saved.resourceType}` : '') +
        (saved.resourceId ? `#${saved.resourceId}` : '') +
        (saved.ipAddress ? ` from ${saved.ipAddress}` : '') +
        (success ? '' : ' (failed)'),
    );

    return saved;
  }

  async getLogs(filters: AuditLogFilters = {}): Promise<PaginatedAuditLogs> {
    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(100, Math.max(1, filters.limit ?? 20));

    const where: FindOptionsWhere<AuditLog> = {};

    if (filters.userId) {
      where.actor = filters.userId;
    }
    if (filters.action) {
      where.action = filters.action;
    }
    if (filters.resourceType) {
      where.resourceType = filters.resourceType;
    }
    if (filters.resourceId) {
      where.resourceId = filters.resourceId;
    }

    const startDate = filters.startDate ? new Date(filters.startDate) : undefined;
    const endDate = filters.endDate ? new Date(filters.endDate) : undefined;

    if (startDate && endDate) {
      where.timestamp = Between(startDate, endDate);
    } else if (startDate) {
      where.timestamp = MoreThanOrEqual(startDate);
    } else if (endDate) {
      where.timestamp = LessThanOrEqual(endDate);
    }

    const [data, total] = await this.auditLogRepository.findAndCount({
      where,
      order: { timestamp: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getLogsForUser(userId: string): Promise<AuditLog[]> {
    return this.auditLogRepository.find({
      where: { actor: userId },
      order: { timestamp: 'DESC' },
    });
  }

  /**
   * Anonymises all audit log rows belonging to a user as part of a GDPR
   * right-to-erasure request. The IP address is replaced with `0.0.0.0` and
   * user agent / metadata (which may contain PII) are cleared.
   *
   * This method only uses the injected repository, so it participates in any
   * surrounding transaction when called with a transactional manager-backed
   * repository.
   */
  async anonymizeIpAddressesForUser(userId: string): Promise<number> {
    const result = await this.auditLogRepository
      .createQueryBuilder()
      .update(AuditLog)
      .set({
        ipAddress: '0.0.0.0',
        userAgent: null,
        metadata: null,
      })
      .where('actor = :userId', { userId })
      .execute();

    const affected = result.affected ?? 0;
    this.logger.log(
      `audit: anonymised ${affected} log entr${affected === 1 ? 'y' : 'ies'} for erased user`,
    );

    return affected;
  }

  findByUser(userId: string): AuditEntry[] {
    return this.entries.filter((entry) => entry.actor === userId);
  }

  findByUserAndDateRange(
    userId: string,
    from?: Date,
    to?: Date,
  ): AuditEntry[] {
    const fromTime = from ? from.getTime() : undefined;
    const toTime = to ? to.getTime() : undefined;

    return this.entries.filter((entry) => {
      if (entry.actor !== userId) {
        return false;
      }

      const entryTime = new Date(entry.timestamp).getTime();
      if (Number.isNaN(entryTime)) {
        return false;
      }

      if (fromTime !== undefined && entryTime < fromTime) {
        return false;
      }

      if (toTime !== undefined && entryTime > toTime) {
        return false;
      }

      return true;
    });
  }
}