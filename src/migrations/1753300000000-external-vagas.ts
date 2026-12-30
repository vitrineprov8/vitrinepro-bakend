import { MigrationInterface, QueryRunner } from 'typeorm';

/** Vagas de outros sites (Gupy) e o liga/desliga por lugar. */
export class ExternalVagas1753300000000 implements MigrationInterface {
  name = 'ExternalVagas1753300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "external_vaga_regions" (
        "key" varchar(40) PRIMARY KEY,
        "enabled" boolean NOT NULL DEFAULT false,
        "maxVagas" integer NOT NULL DEFAULT 50,
        "lastSyncedAt" timestamptz NULL,
        "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "external_vagas" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "source" varchar(20) NOT NULL,
        "externalId" varchar(64) NOT NULL,
        "region" varchar(40) NOT NULL,
        "title" varchar(255) NOT NULL,
        "companyName" varchar(255) NOT NULL,
        "city" varchar(120) NOT NULL,
        "state" varchar(60) NOT NULL,
        "segment" varchar(40) NOT NULL,
        "type" varchar(20) NULL,
        "workMode" varchar(20) NULL,
        "url" text NOT NULL,
        "publishedAt" timestamptz NOT NULL,
        "deadline" timestamptz NULL,
        "hidden" boolean NOT NULL DEFAULT false,
        "lastSeenAt" timestamptz NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_external_vagas_source_externalId" UNIQUE ("source", "externalId")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_external_vagas_region_publishedAt"
      ON "external_vagas" ("region", "publishedAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "external_vagas"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "external_vaga_regions"`);
  }
}
