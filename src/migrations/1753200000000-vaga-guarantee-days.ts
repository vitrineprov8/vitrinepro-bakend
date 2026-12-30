import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 1. vagas.guaranteeDays: garantia de reposição definida por vaga (default 90).
 * 2. placements.guaranteeDays: prazo congelado na contratação. Null = 90.
 * 3. Salário/fee gravados como 0 viram null ("a combinar").
 */
export class VagaGuaranteeDays1753200000000 implements MigrationInterface {
  name = 'VagaGuaranteeDays1753200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "vagas" ADD COLUMN IF NOT EXISTS "guaranteeDays" integer NOT NULL DEFAULT 90
    `);
    await queryRunner.query(`
      ALTER TABLE "placements" ADD COLUMN IF NOT EXISTS "guaranteeDays" integer NULL
    `);
    await queryRunner.query(`
      UPDATE "vagas" SET
        "salaryMin" = NULLIF("salaryMin", 0),
        "salaryMax" = NULLIF("salaryMax", 0),
        "feePercent" = NULLIF("feePercent", 0),
        "feeAmount" = NULLIF("feeAmount", 0)
      WHERE 0 IN ("salaryMin", "salaryMax", "feePercent", "feeAmount")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "placements" DROP COLUMN IF EXISTS "guaranteeDays"`);
    await queryRunner.query(`ALTER TABLE "vagas" DROP COLUMN IF EXISTS "guaranteeDays"`);
  }
}
