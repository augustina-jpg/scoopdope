import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class SessionService implements OnModuleDestroy {
  private readonly client: Redis;
  private readonly ttlSeconds = 7 * 24 * 60 * 60;

  constructor(configService: ConfigService) {
    this.client = new Redis(configService.get<string>('redis.url')!);
  }

  async create(sessionKey: string, userId: string): Promise<void> {
    await this.client.set(`session:${sessionKey}`, userId, 'EX', this.ttlSeconds);
    await this.client.sadd(`user-sessions:${userId}`, sessionKey);
    await this.client.expire(`user-sessions:${userId}`, this.ttlSeconds);
  }

  async exists(sessionKey: string): Promise<boolean> {
    return (await this.client.exists(`session:${sessionKey}`)) === 1;
  }

  async remove(sessionKey: string): Promise<void> {
    const userId = await this.client.get(`session:${sessionKey}`);
    await this.client.del(`session:${sessionKey}`);
    if (userId) {
      await this.client.srem(`user-sessions:${userId}`, sessionKey);
    }
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const indexKey = `user-sessions:${userId}`;
    const indexedKeys = await this.client.smembers(indexKey);
    const keysToDelete = new Set<string>(indexedKeys.map((k) => `session:${k}`));

    // Fallback: scan for any session keys whose value matches the user id,
    // covering sessions created before the index existed.
    let cursor = '0';
    do {
      const [nextCursor, keys] = await this.client.scan(
        cursor,
        'MATCH',
        'session:*',
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        const values = await this.client.mget(...keys);
        keys.forEach((key, idx) => {
          if (values[idx] === userId) {
            keysToDelete.add(key);
          }
        });
      }
    } while (cursor !== '0');

    if (keysToDelete.size > 0) {
      await this.client.del(...Array.from(keysToDelete));
    }
    await this.client.del(indexKey);
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
  }
}