import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { User } from '../users/user.entity';

@Entity('refresh_tokens')
export class RefreshToken {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  tokenHash: string;

  // Why: refresh tokens belong to a user; deleting the user invalidates all their active sessions.
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column()
  userId: string;

  @Column()
  expiresAt: Date;

  @Column({ default: false })
  revoked: boolean;

  @CreateDateColumn()
  createdAt: Date;
}

/**
 * Repository-style helper for bulk-revoking a user's refresh tokens.
 *
 * Why: GDPR erasure must invalidate every active session for a user in a single
 * statement so it can run inside the erasure transaction without partial state.
 */
export class RefreshTokenRepository {
  /**
   * Marks all refresh tokens belonging to `userId` as revoked in one UPDATE.
   * Returns the number of affected rows.
   */
  static async revokeAllForUser(
    manager: { update: (...args: any[]) => Promise<{ affected?: number }> },
    userId: string,
  ): Promise<number> {
    const result = await manager.update(
      RefreshToken,
      { userId, revoked: false },
      { revoked: true },
    );
    return result?.affected ?? 0;
  }
}