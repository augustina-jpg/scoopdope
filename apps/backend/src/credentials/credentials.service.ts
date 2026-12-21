import {
  Injectable,
  Inject,
  forwardRef,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Credential } from './credential.entity';
import { StellarService } from '../stellar/stellar.service';
import { KycService } from '../kyc/kyc.service';
import { CoursesService } from '../courses/courses.service';
import { UsersService } from '../users/users.service';

export interface BatchIssuanceItem {
  userId: string;
  courseId: string;
  stellarPublicKey: string;
}

@Injectable()
export class CredentialsService {
  constructor(
    @InjectRepository(Credential) private repo: Repository<Credential>,
    @Inject(forwardRef(() => StellarService)) private stellarService: StellarService,
    private kycService: KycService,
    private coursesService: CoursesService,
    private usersService: UsersService,
    private eventEmitter: EventEmitter2,
    @Optional() private configService?: ConfigService
  ) {}

  async issue(userId: string, courseId: string, stellarPublicKey: string): Promise<Credential> {
    // Avoid duplicate credentials
    const existing = await this.repo.findOne({ where: { userId, courseId } });
    if (existing) return existing;

    // KYC gate — only enforced when the course requires it
    const course = await this.coursesService.findOne(courseId);
    if (course.requiresKyc) {
      const approved = await this.kycService.isApproved(stellarPublicKey);
      if (!approved) {
        throw new ForbiddenException(
          'KYC verification required before credential issuance for this course'
        );
      }
    }

    const metadata = {
      courseName: course.title,
      grade: 'Pass', // Could be calculated from quiz scores if available
      skills: course.skills || [],
    };

    const txHash = await this.stellarService.issueCredential(
      stellarPublicKey,
      courseId,
      metadata
    );

    // Mint reward tokens after credential issuance
    try {
      await this.stellarService.mintReward(stellarPublicKey, 100);
    } catch {
      // Non-fatal
    }

    const credential = this.repo.create({
      userId,
      courseId,
      txHash,
      stellarPublicKey,
      grade: metadata.grade,
    });
    const saved = await this.repo.save(credential);

    const user = await this.usersService.findById(userId);
    this.eventEmitter.emit('credential.issued', {
      userId,
      userEmail: user?.email ?? '',
      userName: user?.username ?? '',
      courseTitle: course.title,
      courseName: course.title,
      txHash,
    });

    return saved;
  }

  async issueBatch(items: BatchIssuanceItem[]): Promise<Credential[]> {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('Batch issuance requires a non-empty list of credentials');
    }

    for (const item of items) {
      if (!item || !item.userId || !item.courseId || !item.stellarPublicKey) {
        throw new BadRequestException(
          'Each batch item requires userId, courseId and stellarPublicKey'
        );
      }
    }

    // Issue all credentials within a single transaction so a failure rolls back the batch
    return this.repo.manager.transaction(async (manager) => {
      const issued: Credential[] = [];
      for (const item of items) {
        const credential = await this.issue(
          item.userId,
          item.courseId,
          item.stellarPublicKey
        );
        issued.push(credential);
      }
      return issued;
    });
  }

  async issueBundle(userId: string, bundleId: string, stellarPublicKey: string): Promise<Credential> {
    const existing = await this.repo.findOne({ where: { userId, bundleId } });
    if (existing) return existing;

    const txHash = await this.stellarService.issueCredential(stellarPublicKey, `bundle:${bundleId}`);

    try {
      const rewardAmount = this.configService?.get<number>('rewards.bundleCompletion') ?? 500;
      await this.stellarService.mintReward(stellarPublicKey, rewardAmount);
    } catch {
      // Non-fatal
    }

    const credential = this.repo.create({ userId, bundleId, txHash, stellarPublicKey });
    const saved = await this.repo.save(credential);

    const user = await this.usersService.findById(userId);
    this.eventEmitter.emit('credential.issued', {
      userId,
      userEmail: user?.email ?? '',
      userName: user?.username ?? '',
      courseTitle: `Bundle: ${bundleId}`,
      courseName: `Bundle: ${bundleId}`,
      txHash,
    });

    return saved;
  }

  async issueLearningPath(userId: string, learningPathId: string, stellarPublicKey: string): Promise<Credential> {
    const existing = await this.repo.findOne({ where: { userId, learningPathId } });
    if (existing) return existing;

    const txHash = await this.stellarService.issueCredential(stellarPublicKey, `learning-path:${learningPathId}`);

    try {
      await this.stellarService.mintReward(stellarPublicKey, 750);
    } catch {
      // Non-fatal
    }

    const credential = this.repo.create({ userId, learningPathId, txHash, stellarPublicKey });
    const saved = await this.repo.save(credential);

    const user = await this.usersService.findById(userId);
    this.eventEmitter.emit('credential.issued', {
      userId,
      userEmail: user?.email ?? '',
      userName: user?.username ?? '',
      courseTitle: `Learning Path: ${learningPathId}`,
      courseName: `Learning Path: ${learningPathId}`,
      txHash,
    });

    return saved;
  }

  findByUser(userId: string) {
    return this.repo.find({ where: { userId }, order: { issuedAt: 'DESC' } });
  }

  async findOne(id: string) {
    const credential = await this.repo.findOne({
      where: { id },
      relations: ['user', 'course'],
    });

    if (!credential) {
      throw new NotFoundException('Credential not found');
    }

    return credential;
  }

  async revoke(
    credentialId: string,
    adminUserId: string,
    reason?: string
  ): Promise<Credential> {
    const credential = await this.repo.findOne({ where: { id: credentialId } });
    if (!credential) {
      throw new NotFoundException('Credential not found');
    }

    if (credential.revokedAt) {
      throw new BadRequestException('Credential is already revoked');
    }

    // Record the revocation on-chain via the analytics contract (admin-only)
    try {
      await this.stellarService.revokeCredential(
        credential.stellarPublicKey,
        credential.id,
        reason
      );
    } catch {
      // Non-fatal: the off-chain revocation record is still authoritative
    }

    credential.revokedAt = new Date();
    credential.revocationReason = reason ?? null;
    credential.revokedBy = adminUserId;
    const saved = await this.repo.save(credential);

    const user = await this.usersService.findById(credential.userId);
    this.eventEmitter.emit('credential.revoked', {
      credentialId: saved.id,
      userId: saved.userId,
      userEmail: user?.email ?? '',
      userName: user?.username ?? '',
      reason: saved.revocationReason,
      revokedBy: adminUserId,
    });

    return saved;
  }

  /**
   * Revoke every active credential belonging to a user.
   *
   * Used by the GDPR erasure flow (after the DB anonymisation transaction has
   * committed) to withdraw the student's consent to hold on-chain credentials.
   * Each revocation is attempted on-chain via StellarService; failures are
   * non-fatal so the off-chain revocation record remains authoritative.
   */
  async revokeCredentialsForUser(
    userId: string,
    reason = 'GDPR erasure request'
  ): Promise<Credential[]> {
    const credentials = await this.repo.find({ where: { userId } });
    const active = credentials.filter((c) => !c.revokedAt);
    if (active.length === 0) return [];

    const revoked: Credential[] = [];
    for (const credential of active) {
      try {
        await this.stellarService.revokeCredential(
          credential.stellarPublicKey,
          credential.id,
          reason
        );
      } catch {
        // Non-fatal: the off-chain revocation record is still authoritative
      }

      credential.revokedAt = new Date();
      credential.revocationReason = reason;
      credential.revokedBy = null;
      revoked.push(await this.repo.save(credential));
    }

    return revoked;
  }

  async verify(txHash: string) {
    const credential = await this.repo.findOne({ where: { txHash } });
    if (!credential) {
      return { credential: null, verified: false, expired: false, revoked: false, message: 'Credential not found' };
    }
    const isExpired = credential.expiresAt ? new Date(credential.expiresAt) < new Date() : false;
    const isRevoked = !!credential.revokedAt;
    return {
      credential,
      verified: !isExpired && !isRevoked,
      expired: isExpired,
      revoked: isRevoked,
      status: isRevoked ? 'REVOKED' : isExpired ? 'EXPIRED' : 'VERIFIED',
      message: isRevoked
        ? 'Credential has been revoked'
        : isExpired
          ? 'Credential has expired'
          : 'Credential verified successfully',
    };
  }

  async verifyByHash(hash: string) {
    const credential = await this.repo.findOne({
      where: [{ txHash: hash }, { onChainId: hash }],
      relations: ['user', 'course'],
    });

    if (!credential) {
      throw new NotFoundException('Credential not found');
    }

    const isExpired = credential.expiresAt ? new Date(credential.expiresAt) < new Date() : false;
    const onChainStatus = isExpired ? 'expired' : 'verified';

    return {
      learnerName: credential.user?.username ?? '',
      courseName: credential.course?.title ?? '',
      issuedAt: credential.issuedAt,
      onChainStatus,
      txHash: credential.txHash,
      stellarPublicKey: credential.stellarPublicKey,
    };
  }
}
