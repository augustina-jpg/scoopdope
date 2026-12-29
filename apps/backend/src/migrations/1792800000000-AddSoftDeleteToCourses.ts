import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Issue #1539 – Soft-delete pattern for courses and users.
 *
 * Changes:
 *   1. Add `deleted_at TIMESTAMPTZ` to `courses` (the users table already has
 *      a `deletedAt` column; this migration upgrades it to match the standard
 *      snake_case column name used by TypeORM's @DeleteDateColumn).
 *   2. Add a partial index on `courses.deleted_at` for fast "not deleted" scans.
 *   3. Change certificate FKs from ON DELETE CASCADE to ON DELETE SET NULL so
 *      on-chain credential records are never destroyed when a course or user is
 *      hard-deleted.
 */
export class AddSoftDeleteToCourses1792800000000 implements MigrationInterface {
  name = 'AddSoftDeleteToCourses1792800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // -----------------------------------------------------------------------
    // 1. Add deleted_at to courses
    // -----------------------------------------------------------------------
    const coursesHasDeletedAt = await queryRunner.hasColumn('courses', 'deleted_at');
    if (!coursesHasDeletedAt) {
      await queryRunner.query(
        `ALTER TABLE "courses" ADD COLUMN "deleted_at" TIMESTAMPTZ DEFAULT NULL`,
      );
    }

    // Migrate legacy boolean flag: treat rows where isDeleted = true as
    // soft-deleted at epoch so they don't surface in public queries.
    await queryRunner.query(`
      UPDATE "courses"
      SET "deleted_at" = NOW()
      WHERE "is_deleted" = TRUE
        AND "deleted_at" IS NULL
    `).catch(() => {
      // isDeleted / is_deleted column may not exist in all environments; ignore.
    });

    // Partial index — only indexes non-deleted rows for the common hot path.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_courses_deleted_at"
      ON "courses" ("deleted_at")
      WHERE "deleted_at" IS NULL
    `);

    // -----------------------------------------------------------------------
    // 2. Rename users.deletedAt to users.deleted_at if the column is camelCase
    // -----------------------------------------------------------------------
    const usersHasDeletedAt = await queryRunner.hasColumn('users', 'deleted_at');
    const usersHasDeletedAtCamel = await queryRunner.hasColumn('users', 'deletedAt');
    if (!usersHasDeletedAt && usersHasDeletedAtCamel) {
      await queryRunner.query(
        `ALTER TABLE "users" RENAME COLUMN "deletedAt" TO "deleted_at"`,
      );
    } else if (!usersHasDeletedAt && !usersHasDeletedAtCamel) {
      await queryRunner.query(
        `ALTER TABLE "users" ADD COLUMN "deleted_at" TIMESTAMPTZ DEFAULT NULL`,
      );
    }

    // -----------------------------------------------------------------------
    // 3. Fix certificate FK constraints: CASCADE → SET NULL
    //    Certificate rows are on-chain credentials and must never be destroyed.
    // -----------------------------------------------------------------------
    await this.changeOnDelete(queryRunner, 'certificates', 'userId', 'users', 'id', 'SET NULL');
    await this.changeOnDelete(queryRunner, 'certificates', 'courseId', 'courses', 'id', 'SET NULL');
    await this.changeOnDelete(queryRunner, 'certificates', 'learningPathId', 'learning_paths', 'id', 'SET NULL');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Restore certificate FKs to CASCADE (previous behaviour).
    await this.changeOnDelete(queryRunner, 'certificates', 'userId', 'users', 'id', 'CASCADE');
    await this.changeOnDelete(queryRunner, 'certificates', 'courseId', 'courses', 'id', 'CASCADE');
    await this.changeOnDelete(queryRunner, 'certificates', 'learningPathId', 'learning_paths', 'id', 'CASCADE');

    // Drop deleted_at index and column from courses.
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_courses_deleted_at"`);
    await queryRunner.query(`ALTER TABLE "courses" DROP COLUMN IF EXISTS "deleted_at"`);
  }

  /**
   * Drop all existing FKs on `table.column` and recreate with the given
   * ON DELETE action. Uses the information schema to avoid hardcoded names.
   */
  private async changeOnDelete(
    queryRunner: QueryRunner,
    table: string,
    column: string,
    referencedTable: string,
    referencedColumn: string,
    onDelete: 'CASCADE' | 'SET NULL' | 'NO ACTION' | 'RESTRICT',
  ): Promise<void> {
    // Discover existing FK names (Postgres).
    const existing: Array<{ constraint_name: string }> = await queryRunner.query(
      `
        SELECT tc.constraint_name
        FROM information_schema.table_constraints AS tc
        JOIN information_schema.key_column_usage AS kcu
          ON tc.constraint_name = kcu.constraint_name
         AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_name  = $1
          AND kcu.column_name = $2
      `,
      [table, column],
    ).catch(() => []);

    for (const row of existing) {
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP CONSTRAINT IF EXISTS "${row.constraint_name}"`,
      );
    }

    const newConstraintName = `FK_${table}_${column}_${referencedTable}`;
    await queryRunner.query(`
      ALTER TABLE "${table}"
        ADD CONSTRAINT "${newConstraintName}"
        FOREIGN KEY ("${column}")
        REFERENCES "${referencedTable}" ("${referencedColumn}")
        ON DELETE ${onDelete}
    `).catch(() => {
      // Referenced table may not exist in test environments; ignore.
    });
  }
}
