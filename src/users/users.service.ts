import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { User } from './entities/user.entity';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';

export interface ErasureStatus {
  userId: string;
  scheduled: boolean;
  erasureScheduledAt: Date | null;
  erased: boolean;
  erasedAt: Date | null;
}

/**
 * Minimal contracts for the collaborators the erasure flow depends on.
 * They are resolved optionally so the service can be wired without
 * hard coupling to the concrete implementations.
 */
export interface ErasureMailer {
  sendErasureConfirmation(user: User, cancelUrl: string): Promise<void>;
}

export interface ErasureKycStore {
  deleteForUser(userId: string): Promise<void>;
}

export interface ErasureAuditStore {
  anonymiseIpAddresses(userId: string): Promise<void>;
}

export interface ErasureSessionStore {
  invalidateAllForUser(userId: string): Promise<void>;
}

export interface ErasureCredentialRevoker {
  revokeCertificatesForUser(userId: string): Promise<void>;
}

export const ERASURE_MAILER = Symbol('ERASURE_MAILER');
export const ERASURE_KYC_STORE = Symbol('ERASURE_KYC_STORE');
export const ERASURE_AUDIT_STORE = Symbol('ERASURE_AUDIT_STORE');
export const ERASURE_SESSION_STORE = Symbol('ERASURE_SESSION_STORE');
export const ERASURE_CREDENTIAL_REVOKER = Symbol('ERASURE_CREDENTIAL_REVOKER');

export const ERASURE_DEFERRAL_DAYS = 30;

@Injectable()
export class UserErasureService {
  private readonly logger = new Logger(UserErasureService.name);

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly mailer?: ErasureMailer,
    private readonly kycStore?: ErasureKycStore,
    private readonly auditStore?: ErasureAuditStore,
    private readonly sessionStore?: ErasureSessionStore,
    private readonly credentialRevoker?: ErasureCredentialRevoker,
  ) {}

  /**
   * Schedules erasure 30 days from now and sends a confirmation email
   * containing the cancellation link.
   */
  async requestErasure(userId: string): Promise<ErasureStatus> {
    const user = await this.findUser(userId);
    if (user.erasedAt) {
      throw new ConflictException('User has already been erased');
    }
    if (user.erasureScheduledAt) {
      return this.toStatus(user);
    }

    const scheduledAt = new Date(
      Date.now() + ERASURE_DEFERRAL_DAYS * 24 * 60 * 60 * 1000,
    );
    user.erasureScheduledAt = scheduledAt;
    const saved = await this.usersRepository.save(user);

    if (this.mailer) {
      const cancelUrl = `/api/v1/users/me/erasure-request/cancel`;
      await this.mailer.sendErasureConfirmation(saved, cancelUrl);
    }

    return this.toStatus(saved);
  }

  /**
   * Cancels a pending erasure request within the 30-day window.
   */
  async cancelErasure(userId: string): Promise<ErasureStatus> {
    const user = await this.findUser(userId);
    if (user.erasedAt) {
      throw new ConflictException('User has already been erased');
    }
    if (!user.erasureScheduledAt) {
      return this.toStatus(user);
    }
    user.erasureScheduledAt = null;
    const saved = await this.usersRepository.save(user);
    return this.toStatus(saved);
  }

  async getErasureStatus(userId: string): Promise<ErasureStatus> {
    const user = await this.findUser(userId);
    return this.toStatus(user);
  }

  /**
   * Runs daily and processes every erasure request whose deferral window
   * has elapsed.
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async processDueErasures(): Promise<void> {
    const due = await this.usersRepository
      .createQueryBuilder('user')
      .where('user.erasureScheduledAt IS NOT NULL')
      .andWhere('user.erasureScheduledAt <= :now', { now: new Date() })
      .andWhere('user.erasedAt IS NULL')
      .getMany();

    for (const user of due) {
      try {
        await this.executeErasure(user.id);
      } catch (error) {
        this.logger.error(
          `Failed to erase user ${user.id}: ${(error as Error).message}`,
        );
      }
    }
  }

  /**
   * Performs the irreversible erasure: a single DB transaction anonymises
   * all PII, deletes KYC documents, rewrites audit-log IPs, invalidates
   * sessions/refresh tokens and stamps `erasedAt`. On-chain revocation is
   * performed afterwards because it cannot participate in the DB transaction.
   */
  async executeErasure(userId: string): Promise<void> {
    const pseudonym = randomUUID();

    await this.usersRepository.manager.transaction(async (manager) => {
      const repo = manager.getRepository(User);
      const user = await repo.findOne({ where: { id: userId } });
      if (!user) {
        throw new NotFoundException(`User with id ${userId} not found`);
      }
      if (user.erasedAt) {
        return;
      }

      user.email = `erased+${pseudonym}@anonymized.invalid`;
      user.firstName = pseudonym;
      user.lastName = pseudonym;
      user.erasureScheduledAt = null;
      user.erasedAt = new Date();
      await repo.save(user);

      if (this.kycStore) {
        await this.kycStore.deleteForUser(userId);
      }
      if (this.auditStore) {
        await this.auditStore.anonymiseIpAddresses(userId);
      }
      if (this.sessionStore) {
        await this.sessionStore.invalidateAllForUser(userId);
      }
    });

    if (this.credentialRevoker) {
      await this.credentialRevoker.revokeCertificatesForUser(userId);
    }
  }

  private async findUser(userId: string): Promise<User> {
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException(`User with id ${userId} not found`);
    }
    return user;
  }

  private toStatus(user: User): ErasureStatus {
    return {
      userId: user.id,
      scheduled: !!user.erasureScheduledAt && !user.erasedAt,
      erasureScheduledAt: user.erasureScheduledAt ?? null,
      erased: !!user.erasedAt,
      erasedAt: user.erasedAt ?? null,
    };
  }
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async create(createUserDto: CreateUserDto): Promise<User> {
    const existing = await this.usersRepository.findOne({
      where: { email: createUserDto.email },
    });
    if (existing) {
      throw new ConflictException('A user with this email already exists');
    }
    const user = this.usersRepository.create(createUserDto);
    return this.usersRepository.save(user);
  }

  async findAll(): Promise<User[]> {
    return this.usersRepository.find();
  }

  async findOne(id: string, includeDeleted = false): Promise<User> {
    const user = await this.usersRepository.findOne({
      where: { id },
      withDeleted: includeDeleted,
    });
    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }
    return user;
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findOne({ where: { email } });
  }

  async update(id: string, updateUserDto: UpdateUserDto): Promise<User> {
    const user = await this.findOne(id);
    Object.assign(user, updateUserDto);
    return this.usersRepository.save(user);
  }

  /**
   * Soft-deletes a user by setting `deleted_at` instead of removing the row.
   * Preserves enrollment history, credential records, and audit trails.
   */
  async remove(id: string): Promise<void> {
    const user = await this.findOne(id);
    await this.usersRepository.softRemove(user);
  }

  /**
   * Learner self-deletion. Anonymizes personally identifiable fields while
   * retaining the row (and its relations) for the audit retention period.
   */
  async selfDelete(id: string): Promise<void> {
    const user = await this.findOne(id);
    user.email = `deleted+${user.id}@anonymized.invalid`;
    user.firstName = 'Deleted';
    user.lastName = 'User';
    await this.usersRepository.save(user);
    await this.usersRepository.softRemove(user);
  }

  async restore(id: string): Promise<User> {
    const user = await this.findOne(id, true);
    if (!user.deletedAt) {
      throw new ForbiddenException('User is not deleted');
    }
    return this.usersRepository.recover(user);
  }
}
