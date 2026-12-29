import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../metrics/metrics.service';

export interface DatabasePoolStatus {
  configured: {
    min: number;
    max: number;
    idleTimeoutMs: number;
    connectionTimeoutMs: number;
  };
  total: number;
  idle: number;
  waiting: number;
  active: number;
  utilization: number;
}

export interface DatabasePoolHealth {
  status: 'ok' | 'degraded' | 'error';
  pool: {
    total: number;
    idle: number;
    waiting: number;
  };
}

const DEGRADED_WAITING_THRESHOLD = 5;
const ERROR_WAITING_THRESHOLD = 20;

@Injectable()
export class DatabasePoolService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabasePoolService.name);
  private logTimer?: NodeJS.Timeout;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly metricsService: MetricsService,
  ) {}

  onModuleInit() {
    this.logPoolStatus();
    this.logTimer = setInterval(() => this.logPoolStatus(), 30_000);
    this.logTimer.unref();
  }

  onModuleDestroy() {
    if (this.logTimer) clearInterval(this.logTimer);
  }

  getHealth(): DatabasePoolHealth {
    const { total, idle, waiting } = this.readPoolCounters();
    this.metricsService.setDatabasePoolWaitingCount(waiting);

    let status: DatabasePoolHealth['status'] = 'ok';
    if (waiting > ERROR_WAITING_THRESHOLD) {
      status = 'error';
    } else if (waiting > DEGRADED_WAITING_THRESHOLD) {
      status = 'degraded';
    }

    return {
      status,
      pool: { total, idle, waiting },
    };
  }

  private readPoolCounters(): { total: number; idle: number; waiting: number } {
    const pool = (this.dataSource.driver as { master?: {
      totalCount?: number;
      idleCount?: number;
      waitingCount?: number;
    } }).master;
    return {
      total: pool?.totalCount ?? 0,
      idle: pool?.idleCount ?? 0,
      waiting: pool?.waitingCount ?? 0,
    };
  }

  getStatus(): DatabasePoolStatus {
    const { total, idle, waiting } = this.readPoolCounters();
    const max = this.configService.get<number>('database.poolMax') ?? 20;
    const active = Math.max(0, total - idle);

    return {
      configured: {
        min: this.configService.get<number>('database.poolMin') ?? 5,
        max,
        idleTimeoutMs: this.configService.get<number>('database.idleTimeoutMs') ?? 30_000,
        connectionTimeoutMs:
          this.configService.get<number>('database.connectionTimeoutMs') ?? 2_000,
      },
      total,
      idle,
      waiting,
      active,
      utilization: max > 0 ? active / max : 0,
    };
  }

  private logPoolStatus() {
    const status = this.getStatus();
    this.metricsService.setDatabasePoolSize('total', status.total);
    this.metricsService.setDatabasePoolSize('idle', status.idle);
    this.metricsService.setDatabasePoolSize('active', status.active);
    this.metricsService.setDatabasePoolSize('waiting', status.waiting);
    this.metricsService.setDatabasePoolWaitingCount(status.waiting);
    this.metricsService.setDatabasePoolUtilization(status.utilization);
    this.logger.log(
      `Database pool: ${status.active} active, ${status.idle} idle, ${status.waiting} waiting ` +
        `(${(status.utilization * 100).toFixed(1)}% of ${status.configured.max})`,
    );
  }
}
