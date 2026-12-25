import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { Queue } from 'bullmq';

export type DeadLetterStatus = 'pending' | 'replayed' | 'discarded';

@Entity('dead_letter_jobs')
export class DeadLetterJob {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'varchar', length: 255 })
  jobType: string;

  @Index()
  @Column({ type: 'varchar', length: 255, nullable: true })
  queueName: string | null;

  @Column({ type: 'jsonb' })
  payload: Record<string, any>;

  @Column({ type: 'text' })
  error: string;

  @Column({ type: 'int', default: 0 })
  attemptsMade: number;

  @Index()
  @Column({ type: 'varchar', length: 32, default: 'pending' })
  status: DeadLetterStatus;

  @Index()
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  replayedAt: Date | null;
}

export interface EnqueueDeadLetterInput {
  jobType: string;
  queueName?: string | null;
  payload: Record<string, any>;
  error: string;
  attemptsMade?: number;
}

export interface ListDeadLetterOptions {
  page?: number;
  limit?: number;
  status?: DeadLetterStatus;
  jobType?: string;
}

export interface PaginatedDeadLetterResult {
  items: DeadLetterJob[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface DlqAlertService {
  send(alertType: string, context: Record<string, any>): Promise<void> | void;
}

export const DLQ_DEPTH_ALERT_THRESHOLD = 10;

@Injectable()
export class DlqService {
  private readonly logger = new Logger(DlqService.name);

  constructor(
    @InjectRepository(DeadLetterJob)
    private readonly deadLetterRepository: Repository<DeadLetterJob>,
    @Optional()
    private readonly alertService?: DlqAlertService,
    @Optional()
    private readonly queueResolver?: (queueName: string) => Queue | undefined,
  ) {}

  /**
   * Persist a failed job into the dead letter queue and emit an alert.
   * If the DLQ depth exceeds the configured threshold, an additional
   * page-on-call alert is emitted.
   */
  async enqueue(input: EnqueueDeadLetterInput): Promise<DeadLetterJob> {
    const entity = this.deadLetterRepository.create({
      jobType: input.jobType,
      queueName: input.queueName ?? null,
      payload: input.payload ?? {},
      error: input.error,
      attemptsMade: input.attemptsMade ?? 0,
      status: 'pending',
      replayedAt: null,
    });

    const saved = await this.deadLetterRepository.save(entity);

    this.logger.warn(
      `Job dead-lettered: type=${saved.jobType} queue=${saved.queueName ?? 'unknown'} id=${saved.id} error=${saved.error}`,
    );

    await this.safeAlert('JOB_DEAD_LETTERED', {
      id: saved.id,
      jobType: saved.jobType,
      queueName: saved.queueName,
      error: saved.error,
      attemptsMade: saved.attemptsMade,
      payloadSummary: this.summarizePayload(saved.payload),
    });

    await this.checkDepthThreshold();

    return saved;
  }

  /**
   * List dead-lettered jobs with pagination and optional filters.
   */
  async list(options: ListDeadLetterOptions = {}): Promise<PaginatedDeadLetterResult> {
    const page = Math.max(1, options.page ?? 1);
    const limit = Math.min(100, Math.max(1, options.limit ?? 20));

    const where: Record<string, any> = {};
    if (options.status) {
      where.status = options.status;
    }
    if (options.jobType) {
      where.jobType = options.jobType;
    }

    const [items, total] = await this.deadLetterRepository.findAndCount({
      where,
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Retrieve a single dead-lettered job by id.
   */
  async findById(id: string): Promise<DeadLetterJob> {
    const job = await this.deadLetterRepository.findOne({ where: { id } });
    if (!job) {
      throw new NotFoundException(`Dead letter job ${id} not found`);
    }
    return job;
  }

  /**
   * Replay a dead-lettered job by re-adding it to its originating BullMQ queue.
   */
  async replay(id: string): Promise<DeadLetterJob> {
    const job = await this.findById(id);

    if (job.status === 'replayed') {
      throw new Error(`Dead letter job ${id} has already been replayed`);
    }

    if (!job.queueName) {
      throw new Error(`Dead letter job ${id} has no originating queue to replay to`);
    }

    const queue = this.queueResolver?.(job.queueName);
    if (!queue) {
      throw new Error(`Queue "${job.queueName}" is not available for replay`);
    }

    await queue.add(job.jobType, job.payload, {
      attempts: Math.max(1, job.attemptsMade || 1),
    });

    job.status = 'replayed';
    job.replayedAt = new Date();
    const updated = await this.deadLetterRepository.save(job);

    this.logger.log(`Replayed dead letter job ${id} to queue "${job.queueName}"`);

    return updated;
  }

  /**
   * Count pending dead-lettered jobs.
   */
  async getDepth(): Promise<number> {
    return this.deadLetterRepository.count({ where: { status: 'pending' } });
  }

  /**
   * Emit a page-on-call alert when DLQ depth exceeds the threshold.
   */
  async checkDepthThreshold(): Promise<number> {
    const depth = await this.getDepth();
    if (depth > DLQ_DEPTH_ALERT_THRESHOLD) {
      await this.safeAlert('DLQ_DEPTH_EXCEEDED', {
        depth,
        threshold: DLQ_DEPTH_ALERT_THRESHOLD,
      });
    }
    return depth;
  }

  private async safeAlert(alertType: string, context: Record<string, any>): Promise<void> {
    if (!this.alertService) {
      return;
    }
    try {
      await this.alertService.send(alertType, context);
    } catch (err) {
      this.logger.error(
        `Failed to send DLQ alert "${alertType}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private summarizePayload(payload: Record<string, any>): string {
    try {
      const json = JSON.stringify(payload ?? {});
      return json.length > 200 ? `${json.slice(0, 200)}…` : json;
    } catch {
      return '[unserializable payload]';
    }
  }
}