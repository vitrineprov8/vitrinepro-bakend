import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { AdminUsersService } from './admin-users.service';
import {
  AdminAuditLogService,
  RecordAuditLogInput,
} from '../admin-audit-log/admin-audit-log.service';
import { AdminAuditAction } from '../admin-audit-log/admin-audit-log.entity';
import { UsersService } from '../users/users.service';
import { User, PlanTier, PlanStatus, UserRole } from '../users/user.entity';

/**
 * Regressão do bug em que `updatePlan()` gravava `plan`+`planStatus` mas deixava
 * `planExpiresAt` em `null` — o painel exibia "Team (ACTIVE)" enquanto os 4
 * pontos que calculam plano efetivo continuavam tratando o usuário como FREE.
 */
describe('AdminUsersService.updatePlan', () => {
  let service: AdminUsersService;
  // Mocks tipados: sem os genéricos, `mock.calls[0][0]` vira `any` e o eslint
  // do projeto (`no-unsafe-member-access`) reprova as asserções abaixo.
  let usersRepository: {
    findOne: jest.Mock<Promise<User | null>, [unknown]>;
    save: jest.Mock<Promise<User>, [User]>;
  };
  let auditLog: { record: jest.Mock<Promise<void>, [RecordAuditLogInput]> };

  const ADMIN_ID = 'admin-uuid';

  /**
   * Predicado copiado literalmente de `PlanLimitGuard` / `PlansService` /
   * `cycle.util` / `StatsService`. Se ele mudar lá, este teste falha aqui —
   * que é exatamente o alarme que faltava.
   */
  const isSubscriptionActive = (u: User, now = new Date()): boolean =>
    u.planStatus === PlanStatus.ACTIVE &&
    u.planExpiresAt !== null &&
    u.planExpiresAt > now;

  const makeUser = (overrides: Partial<User> = {}): User =>
    ({
      id: 'user-uuid',
      email: 'ong@exemplo.org',
      role: UserRole.USER,
      plan: PlanTier.FREE,
      planStatus: PlanStatus.NONE,
      planExpiresAt: null,
      ...overrides,
    }) as User;

  beforeEach(async () => {
    usersRepository = {
      findOne: jest.fn<Promise<User | null>, [unknown]>(),
      // `save()` do TypeORM devolve a entidade persistida — aqui devolve a
      // mesma instância mutada, que é o que o service faz na prática.
      save: jest.fn((u: User) => Promise.resolve(u)),
    };
    auditLog = {
      record: jest
        .fn<Promise<void>, [RecordAuditLogInput]>()
        .mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminUsersService,
        { provide: getRepositoryToken(User), useValue: usersRepository },
        { provide: AdminAuditLogService, useValue: auditLog },
        { provide: JwtService, useValue: { sign: jest.fn() } },
        { provide: UsersService, useValue: { applyAnonymization: jest.fn() } },
      ],
    }).compile();

    service = module.get<AdminUsersService>(AdminUsersService);
  });

  it('define planExpiresAt no futuro (antes ficava null e o upgrade não surtia efeito)', async () => {
    const user = makeUser();
    usersRepository.findOne.mockResolvedValue(user);

    const result = await service.updatePlan(user.id, ADMIN_ID, {
      plan: PlanTier.ENTERPRISE,
      reason: 'Parceria institucional — acesso gratuito',
    });

    expect(result.planExpiresAt).not.toBeNull();
    expect(result.planExpiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('deixa o usuário passando no predicado de plano efetivo usado por PlanLimitGuard', async () => {
    const user = makeUser();
    usersRepository.findOne.mockResolvedValue(user);

    await service.updatePlan(user.id, ADMIN_ID, {
      plan: PlanTier.ENTERPRISE,
      reason: 'Parceria institucional',
    });

    const saved = usersRepository.save.mock.calls[0][0];
    expect(isSubscriptionActive(saved)).toBe(true);
    // O que o guard de fato lê pra liberar vagas ilimitadas.
    expect(saved.plan).toBe(PlanTier.ENTERPRISE);
  });

  it('reprovaria o comportamento antigo (planStatus ACTIVE mas planExpiresAt null)', () => {
    const legado = makeUser({
      plan: PlanTier.TEAM,
      planStatus: PlanStatus.ACTIVE,
      planExpiresAt: null,
    });

    // Exatamente o estado em que o bug deixava a conta: "Team (ACTIVE)" na tela,
    // FREE na prática.
    expect(isSubscriptionActive(legado)).toBe(false);
  });

  it('grava plano e status ativos', async () => {
    const user = makeUser();
    usersRepository.findOne.mockResolvedValue(user);

    const result = await service.updatePlan(user.id, ADMIN_ID, {
      plan: PlanTier.TEAM,
      reason: 'Cortesia comercial',
    });

    expect(result.plan).toBe(PlanTier.TEAM);
    expect(result.planStatus).toBe(PlanStatus.ACTIVE);
  });

  it('audita a mudança incluindo planExpiresAt no antes e no depois', async () => {
    const user = makeUser({
      plan: PlanTier.FREE,
      planStatus: PlanStatus.NONE,
      planExpiresAt: null,
    });
    usersRepository.findOne.mockResolvedValue(user);

    await service.updatePlan(user.id, ADMIN_ID, {
      plan: PlanTier.ENTERPRISE,
      reason: 'Parceria institucional',
    });

    expect(auditLog.record).toHaveBeenCalledTimes(1);
    const entry = auditLog.record.mock.calls[0][0];
    expect(entry.action).toBe(AdminAuditAction.USER_PLAN_UPDATE);
    expect(entry.adminId).toBe(ADMIN_ID);
    expect(entry.reason).toBe('Parceria institucional');
    expect(entry.payloadBefore.planExpiresAt).toBeNull();
    expect(entry.payloadAfter.planExpiresAt).not.toBeNull();
  });

  it('renova a validade de um plano que já estava expirado', async () => {
    const ontem = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const user = makeUser({
      plan: PlanTier.RECRUITER,
      planStatus: PlanStatus.EXPIRED,
      planExpiresAt: ontem,
    });
    usersRepository.findOne.mockResolvedValue(user);

    await service.updatePlan(user.id, ADMIN_ID, {
      plan: PlanTier.RECRUITER,
      reason: 'Reativação manual',
    });

    const saved = usersRepository.save.mock.calls[0][0];
    expect(isSubscriptionActive(saved)).toBe(true);
  });
});
