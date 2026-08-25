import { getCurrentCycle } from './cycle.util';
import { User, PlanTier, PlanStatus } from '../users/user.entity';

/**
 * Regressão do bug em que a janela de faturamento era fixada em
 * `[planExpiresAt - 30d, planExpiresAt]`. Isso só funciona quando o
 * vencimento está a ≤30 dias (fluxo de pagamento). O override manual do admin
 * (`AdminUsersService.updatePlan`) concede 365 dias de uma vez — a janela
 * caía inteira no futuro, `now` não pertencia a ciclo nenhum, a cota nunca
 * renovava e a UI mostrava "Renova em" quase um ano à frente.
 */
describe('getCurrentCycle', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const CYCLE = 30 * DAY;

  const makeUser = (overrides: Partial<User> = {}): User =>
    ({
      id: 'user-uuid',
      plan: PlanTier.TEAM,
      planStatus: PlanStatus.ACTIVE,
      planExpiresAt: null,
      ...overrides,
    }) as User;

  const daysFromNow = (d: number) => new Date(Date.now() + d * DAY);

  it('mantém o comportamento do fluxo de pagamento (vence em ≤30 dias)', () => {
    const planExpiresAt = daysFromNow(10);
    const { start, end } = getCurrentCycle(makeUser({ planExpiresAt }));

    expect(end.getTime()).toBe(planExpiresAt.getTime());
    expect(end.getTime() - start.getTime()).toBe(CYCLE);
  });

  it('recua em passos de 30 dias num plano manual de 365 dias', () => {
    const planExpiresAt = daysFromNow(365);
    const now = Date.now();
    const { start, end } = getCurrentCycle(makeUser({ planExpiresAt }));

    // A janela vigente contém `now` — era exatamente isto que quebrava.
    expect(start.getTime()).toBeLessThanOrEqual(now);
    expect(end.getTime()).toBeGreaterThan(now);
    expect(end.getTime() - start.getTime()).toBe(CYCLE);
    // E continua alinhada ao vencimento (diferença múltipla de 30 dias).
    expect((planExpiresAt.getTime() - end.getTime()) % CYCLE).toBe(0);
  });

  it('a janela contém `now` para qualquer duração concedida', () => {
    for (const dias of [1, 29, 30, 31, 60, 90, 180, 365, 730]) {
      const now = Date.now();
      const { start, end } = getCurrentCycle(
        makeUser({ planExpiresAt: daysFromNow(dias) }),
      );
      expect(start.getTime()).toBeLessThanOrEqual(now);
      expect(end.getTime()).toBeGreaterThan(now);
    }
  });

  it('cai no mês-calendário UTC quando o plano não está ativo', () => {
    const now = new Date();
    const { start, end } = getCurrentCycle(
      makeUser({ planStatus: PlanStatus.NONE, planExpiresAt: daysFromNow(365) }),
    );

    expect(start.getTime()).toBe(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    expect(end.getTime()).toBe(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    );
  });

  it('cai no mês-calendário UTC quando `planExpiresAt` é null (upgrade cosmético)', () => {
    const now = new Date();
    const { start } = getCurrentCycle(makeUser({ planExpiresAt: null }));

    expect(start.getTime()).toBe(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
  });
});
