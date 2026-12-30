import { PlanStatus, PlanTier } from './user.entity';

/**
 * Condição SQL de "esta conta é uma empresa".
 *
 * `isCompany` só é gravado no cadastro. Quem entrou como hunter/candidato e
 * depois recebeu um plano Team/Enterprise continua com `isCompany=false`, mesmo
 * publicando vagas como empresa. Por isso também contam as contas com plano
 * Team/Enterprise vigente que já publicaram vaga (a exigência de vaga deixa de
 * fora contas internas e de teste que só têm o plano).
 *
 * `hiringNow` restringe esse segundo grupo a quem tem vaga publicada agora.
 *
 * @param alias alias da tabela `users` na query
 */
export function companyAccountSql(alias: string, opts: { hiringNow?: boolean } = {}): string {
  const vagaCondition = opts.hiringNow
    ? `v."status" = 'PUBLISHED' AND (v."deadline" IS NULL OR v."deadline" > NOW())`
    : `v."publishedAt" IS NOT NULL`;

  return `(
    "${alias}"."isCompany" = true
    OR (
      "${alias}"."plan" IN ('${PlanTier.TEAM}', '${PlanTier.ENTERPRISE}')
      AND "${alias}"."planStatus" = '${PlanStatus.ACTIVE}'
      AND "${alias}"."planExpiresAt" > NOW()
      AND EXISTS (
        SELECT 1 FROM "vagas" v
        LEFT JOIN "teams" t ON t."id" = v."teamId"
        WHERE COALESCE(t."ownerId", v."createdById") = "${alias}"."id"
          AND ${vagaCondition}
      )
    )
  )`;
}
