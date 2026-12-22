import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Unique,
  Index,
} from 'typeorm';
import { User } from '../users/user.entity';
import { Course } from '../courses/course.entity';
import { LearningPath } from '../learning-paths/learning-path.entity';

@Entity('certificates')
@Unique(['userId', 'courseId'])
@Index(['userId', 'learningPathId'], {
  unique: true,
  where: `"learningPathId" IS NOT NULL`,
})
export class Certificate {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column()
  userId!: string;

  /**
   * SET NULL on user hard-delete so on-chain credential records are not
   * cascade-deleted. Certificate records are legally significant and must
   * survive user removal. The userId column remains for the audit trail.
   */
  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'userId' })
  user!: User | null;

  // Why: course certificates reference a course; path certificates leave this null.
  @Column({ nullable: true })
  courseId!: string | null;

  /**
   * SET NULL on course hard-delete. Issued certificates are on-chain records
   * of credentials earned; they must not be destroyed when a course is removed.
   */
  @ManyToOne(() => Course, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'courseId' })
  course!: Course | null;

  // Why: learning-path certificates reference a learning path; course certificates leave this null.
  @Column({ nullable: true })
  learningPathId!: string | null;

  /**
   * SET NULL on learning-path hard-delete so path-level certificates are
   * preserved as verifiable credentials even after path removal.
   */
  @ManyToOne(() => LearningPath, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'learningPathId' })
  learningPath!: LearningPath | null;

  // Why: distinguishes course-level credentials from higher-level learning-path credentials.
  @Column({ default: 'course' })
  certificateType!: 'course' | 'learning_path';

  @Column()
  certificateHash!: string;

  @Column({ nullable: true })
  ipfsHash!: string;

  @Column({ nullable: true })
  stellarTransactionId!: string;

  @Column({ default: 'pending' })
  status!: 'pending' | 'minted' | 'verified';

  @Column({ nullable: true })
  pdfUrl!: string;

  @Column({ nullable: true, type: 'timestamptz' })
  revokedAt: Date | null;

  @CreateDateColumn()
  issuedAt!: Date;
}