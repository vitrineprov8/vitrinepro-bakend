import { User, PlanStatus } from '../users/user.entity';

export interface BillingCycle {
  start: Date;
  end: Date;
}

/** Duração de um ciclo de faturamento (janela de slots de publicação). */
const CYCLE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Derives the current billing cycle for a user.
 *
 * - Paid plans with an active subscription: a **rolling** 30-day window
 *   alinhada ao vencimento (`planExpiresAt`).  A assinatura paga renova de
 *   30 em 30 dias, então a janela vigente é a última que contém `now` ao
 *   recuar de `planExpiresAt` em passos de 30 dias.  Exemplo: plano expira
 *   em 2026-06-10 → ciclo atual 2026-05-11 → 2026-06-10.
 *
 * - FREE users (or users with an expired subscription): the cycle is the
 *   current calendar month in UTC (from the 1st at 00:00 to the 1st of the
 *   next month at 00:00, exclusive end).
 *
 * The cycle `end` is used as the exclusive upper bound in queries
 * (publishedAt >= start AND publishedAt < end).
 *
 * ⚠️ **Por que recuar em passos de 30 dias e não usar `planExpiresAt` direto.**
 * A versão anterior assumia que `planExpiresAt` estava sempre a ≤30 dias no
 * futuro — verdade para o fluxo de pagamento (`subscriptions.service`, que
 * soma 30 dias por cobrança), mas **falso** para o override manual do admin
 * (`AdminUsersService.updatePlan`, que concede 365 dias de uma vez). Nesse
 * caso a janela `[expira-30d, expira]` ficava inteira ~11 meses no futuro:
 * `now` não pertencia a ciclo nenhum, a cota nunca renovava (um único balde
 * de slots valendo o ano todo) e a UI mostrava "Renova em" quase um ano à
 * frente. Recuando em passos de 30 dias o resultado é idêntico ao anterior
 * quando o vencimento está a ≤30 dias, e correto para qualquer duração.
 */
export function getCurrentCycle(user: User): BillingCycle {
  const now = new Date();

  const isSubscriptionActive =
    user.planStatus === PlanStatus.ACTIVE &&
    user.planExpiresAt !== null &&
    user.planExpiresAt > now;

  if (isSubscriptionActive && user.planExpiresAt) {
    // Quantos ciclos inteiros ainda cabem entre agora e o vencimento. O
    // `ceil(...) - 1` garante `start <= now < end` inclusive quando a
    // diferença é múltiplo exato de 30 dias.
    const remaining = user.planExpiresAt.getTime() - now.getTime();
    const cyclesAhead = Math.max(0, Math.ceil(remaining / CYCLE_MS) - 1);
    const end = new Date(user.planExpiresAt.getTime() - cyclesAhead * CYCLE_MS);
    const start = new Date(end.getTime() - CYCLE_MS);
    return { start, end };
  }

  // FREE / expired: calendar month in UTC
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}
