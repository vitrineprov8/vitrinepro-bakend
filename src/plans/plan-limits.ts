import { PlanStatus, PlanTier } from '../users/user.entity';

/**
 * Plano EFETIVO de um usuário — predicado único do backend (RN-PLAN-01):
 * um plano pago só vale com `planStatus=ACTIVE` E `planExpiresAt` no futuro;
 * qualquer outro estado (expirado, pendente, `planExpiresAt` null — o estado
 * cosmético do bug B24) é tratado como FREE.
 *
 * Usar SEMPRE este helper em vez de replicar o predicado — as cópias em
 * `plan-limit.guard.ts`, `plans.service.ts`, `cycle.util.ts` e
 * `stats.service.ts` (MRR) são as 4 originais; novas checagens devem vir daqui.
 */
export function resolveEffectiveTier(
  user: Pick<import('../users/user.entity').User, 'plan' | 'planStatus' | 'planExpiresAt'>,
): PlanTier {
  const active =
    user.planStatus === PlanStatus.ACTIVE &&
    user.planExpiresAt !== null &&
    new Date(user.planExpiresAt) > new Date();
  return active ? user.plan : PlanTier.FREE;
}

/**
 * Monthly vaga publish slots per plan.
 * -1 = unlimited (ENTERPRISE).
 * FREE = 1 slot/month (to allow trial publish).
 */
export const PLAN_VAGA_LIMITS: Record<PlanTier, number> = {
  FREE: 1,
  RECRUITER: 5,
  TEAM: 30,
  ENTERPRISE: -1,
};

/**
 * Monthly price in BRL (0 = free tier).
 */
export const PLAN_PRICES_BRL: Record<PlanTier, number> = {
  FREE: 0,
  RECRUITER: 50,
  TEAM: 350,
  ENTERPRISE: 2500,
};

/**
 * Maximum number of team member seats per plan.
 * -1 = unlimited (ENTERPRISE).
 */
export const PLAN_SEAT_LIMITS: Record<PlanTier, number> = {
  FREE: 1,
  RECRUITER: 1,
  TEAM: 5,
  ENTERPRISE: -1,
};

export const PLAN_NAMES: Record<PlanTier, string> = {
  FREE: 'Gratuito',
  RECRUITER: 'Recruiter',
  TEAM: 'Recruiter Team',
  ENTERPRISE: 'Recruiter Enterprise',
};

/**
 * B27 — segurança de conta **não** é recurso de plano pago. A verificação em
 * duas etapas (2FA/TOTP) está disponível em todos os níveis, inclusive no
 * Gratuito, e é obrigatória para contas ADMIN. Cobrar por ela desalinharia os
 * incentivos: quanto mais contas protegidas, menor o risco de fraude na
 * plataforma — inclusive nas contas que não pagam nada.
 *
 * O que pode virar recurso pago no futuro é a camada organizacional (exigir
 * 2FA de todo o time, SSO/SAML, políticas de sessão), não o 2FA individual.
 */
export const PLAN_FEATURES: Record<PlanTier, string[]> = {
  FREE: [
    'Perfil público',
    'Dashboard básico',
    '1 vaga publicada por mês',
    '1 acesso',
    'Verificação em duas etapas (2FA)',
  ],
  RECRUITER: [
    'Até 5 vagas publicadas por mês',
    'Painel de candidatos',
    'Compartilhamento ilimitado',
    '1 acesso',
  ],
  TEAM: [
    'Até 30 vagas publicadas por mês',
    'Tudo do Recruiter',
    'Até 5 acessos simultâneos',
    'Gestão de clientes (Empresas)',
    'Destaque nas buscas',
  ],
  ENTERPRISE: [
    'Vagas ilimitadas',
    'Tudo do Recruiter Team',
    'Acessos ilimitados',
    'Gestão avançada de clientes',
    'Suporte prioritário',
  ],
};
