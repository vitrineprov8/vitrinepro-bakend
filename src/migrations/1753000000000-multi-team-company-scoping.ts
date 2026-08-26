import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Multi-time (ENTERPRISE) + escopo de clientes por time.
 *
 * Changes:
 *   1. teams: DROP do UNIQUE em ownerId — uma conta ENTERPRISE pode possuir
 *      vários times. O índice simples IDX_teams_ownerId permanece. O gate
 *      "TEAM = 1 time / ENTERPRISE = N" vive em TeamsService.createTeam.
 *   2. teams: logoUrl/cnpj/bio — paridade com a entity (T-T01/T-T08). Em dev
 *      o synchronize:true já criou as colunas; em produção elas nunca tiveram
 *      migração (gap detectado no rework multi-time).
 *   3. companies: teamId UUID NULL + FK SET NULL + índice + backfill para o
 *      único time existente do owner (seguro: neste ponto ownerId ainda era
 *      único, então cada owner tem no máximo 1 time).
 */
export class MultiTeamCompanyScoping1753000000000
  implements MigrationInterface
{
  name = 'MultiTeamCompanyScoping1753000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── 1. teams.ownerId — drop UNIQUE (mantém o índice não-único) ──────────
    // O UNIQUE inline de 1747000006000 gera o nome automático
    // "teams_ownerId_key"; o synchronize do TypeORM em dev pode ter criado um
    // "UQ_..." hasheado — o DO $$ abaixo derruba QUALQUER unique sobre
    // exatamente (ownerId), seja constraint ou índice único.
    await queryRunner.query(`
      ALTER TABLE "teams" DROP CONSTRAINT IF EXISTS "teams_ownerId_key"
    `);
    await queryRunner.query(`
      DO $$
      DECLARE c RECORD;
      BEGIN
        FOR c IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = '"teams"'::regclass
            AND contype = 'u'
            AND (
              -- attname tem tipo name; sem o ::text o array_agg vira name[] e
              -- a comparacao com ARRAY['ownerId'] (text[]) explode com
              -- "operator does not exist: name[] = text[]".
              SELECT array_agg(a.attname::text ORDER BY a.attname::text)
              FROM unnest(conkey) AS k(attnum)
              JOIN pg_attribute a ON a.attrelid = conrelid AND a.attnum = k.attnum
            ) = ARRAY['ownerId']
        LOOP
          EXECUTE format('ALTER TABLE "teams" DROP CONSTRAINT %I', c.conname);
        END LOOP;
        FOR c IN
          SELECT i.relname AS idxname
          FROM pg_index x
          JOIN pg_class i ON i.oid = x.indexrelid
          JOIN pg_class t ON t.oid = x.indrelid
          WHERE t.relname = 'teams'
            AND x.indisunique
            AND NOT x.indisprimary
            AND x.indnatts = 1
            AND (
              SELECT a.attname::text FROM pg_attribute a
              WHERE a.attrelid = t.oid AND a.attnum = x.indkey[0]
            ) = 'ownerId'
        LOOP
          EXECUTE format('DROP INDEX IF EXISTS %I', c.idxname);
        END LOOP;
      END $$;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_teams_ownerId" ON "teams" ("ownerId")
    `);

    // ── 2. teams — colunas de perfil sem migração até aqui ──────────────────
    await queryRunner.query(`
      ALTER TABLE "teams"
        ADD COLUMN IF NOT EXISTS "logoUrl" VARCHAR(500) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "teams"
        ADD COLUMN IF NOT EXISTS "cnpj" VARCHAR(32) NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "teams"
        ADD COLUMN IF NOT EXISTS "bio" TEXT NULL
    `);

    // ── 3. companies.teamId — escopo de carteira por time ───────────────────
    await queryRunner.query(`
      ALTER TABLE "companies"
        ADD COLUMN IF NOT EXISTS "teamId" UUID NULL
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "companies"
          ADD CONSTRAINT "FK_companies_team"
          FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_companies_teamId" ON "companies" ("teamId")
    `);
    // Backfill: cada company legada aponta pro (único) time do seu owner.
    await queryRunner.query(`
      UPDATE "companies" c
      SET "teamId" = t.id
      FROM "teams" t
      WHERE c."teamId" IS NULL AND t."ownerId" = c."ownerId"
    `);

    // ── 4. vagas.teamId — dono da vaga por TIME ─────────────────────────────
    // Sem esta coluna não dá pra saber a que time pertence uma vaga sem
    // cliente: `createdById` não desempata quando o mesmo dono ENTERPRISE tem
    // N times (bug pego no E2E — a vaga do time A aparecia no time B).
    await queryRunner.query(`
      ALTER TABLE "vagas" ADD COLUMN IF NOT EXISTS "teamId" UUID NULL
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        ALTER TABLE "vagas"
          ADD CONSTRAINT "FK_vagas_team"
          FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_vagas_teamId" ON "vagas" ("teamId")
    `);
    // Backfill 1 — vaga com cliente herda o time do cliente (mais confiável).
    await queryRunner.query(`
      UPDATE "vagas" v
      SET "teamId" = c."teamId"
      FROM "companies" c
      WHERE v."companyId" = c.id AND v."teamId" IS NULL AND c."teamId" IS NOT NULL
    `);
    // Backfill 2 — vaga SEM cliente mas de contexto de time (assignedToId
    // preenchido é a impressão digital disso, mesma regra do assertVagaAccess):
    // usa o time mais antigo ao qual o criador pertence. Ambíguo só se o
    // criador já pertencia a vários times ANTES desta migração — aceito e
    // documentado; o caminho novo carimba na criação.
    await queryRunner.query(`
      UPDATE "vagas" v
      SET "teamId" = sub.team_id
      FROM (
        SELECT m."userId" AS user_id, MIN(t."createdAt") AS oldest,
               (ARRAY_AGG(t.id ORDER BY t."createdAt"))[1] AS team_id
        FROM "team_members" m
        JOIN "teams" t ON t.id = m."teamId"
        WHERE m.status = 'ACTIVE' AND m."userId" IS NOT NULL
        GROUP BY m."userId"
      ) sub
      WHERE v."teamId" IS NULL
        AND v."assignedToId" IS NOT NULL
        AND sub.user_id = v."createdById"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "vagas" DROP CONSTRAINT IF EXISTS "FK_vagas_team"
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_vagas_teamId"`);
    await queryRunner.query(
      `ALTER TABLE "vagas" DROP COLUMN IF EXISTS "teamId"`,
    );
    await queryRunner.query(`
      ALTER TABLE "companies" DROP CONSTRAINT IF EXISTS "FK_companies_team"
    `);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_companies_teamId"`);
    await queryRunner.query(`
      ALTER TABLE "companies" DROP COLUMN IF EXISTS "teamId"
    `);
    // Não recria o UNIQUE em teams.ownerId: se já existirem múltiplos times
    // por dono, a constraint falharia. Reverter multi-time exige limpeza
    // manual dos times extras antes.
    // logoUrl/cnpj/bio ficam (dados de perfil já em uso).
  }
}
