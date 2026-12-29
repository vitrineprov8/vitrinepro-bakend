import { MigrationInterface, QueryRunner } from 'typeorm';

/** Cupom de campanha passa a poder valer para um plano só e definir os dias de acesso. */
export class CouponPlanDuration1753100000000 implements MigrationInterface {
  name = 'CouponPlanDuration1753100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "coupons"
      ADD COLUMN IF NOT EXISTS "plan" varchar(20) NULL,
      ADD COLUMN IF NOT EXISTS "durationDays" integer NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "coupons"
      DROP COLUMN IF EXISTS "plan",
      DROP COLUMN IF EXISTS "durationDays"
    `);
  }
}
