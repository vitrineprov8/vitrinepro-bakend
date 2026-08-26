import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ForbiddenException } from '@nestjs/common';
import { TeamsService } from './teams.service';
import { Team } from './team.entity';
import { TeamMember, TeamRole } from './team-member.entity';
import { TeamContextHelper } from './team-context.helper';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Vaga } from '../vagas/vaga.entity';
import { User, PlanTier, PlanStatus } from '../users/user.entity';

/**
 * Multi-time (ENTERPRISE) + assentos POR CONTA.
 *
 * Duas regressões cobertas aqui:
 *  1. `createTeam` — o 2º time exige ENTERPRISE (TEAM continua com 1 só), e o
 *     gate usa o plano EFETIVO (um ENTERPRISE expirado não cria nada).
 *  2. `invite` — o limite de assentos conta os membros de TODOS os times do
 *     dono, não de um time só; senão um ENTERPRISE rebaixado pra TEAM
 *     multiplicaria os 5 acessos por quantos times possuísse.
 */
describe('TeamsService — multi-time e assentos agregados', () => {
  let service: TeamsService;
  let teamsRepository: {
    findOne: jest.Mock;
    find: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let teamMembersRepository: {
    findOne: jest.Mock;
    find: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let usersRepository: { update: jest.Mock };
  let mailService: { sendTeamInvite: jest.Mock };
  let seatCountQb: { getCount: jest.Mock };

  const OWNER_ID = 'owner-uuid';
  const TEAM_A = 'team-a-uuid';

  const makeUser = (overrides: Partial<User> = {}): User =>
    ({
      id: OWNER_ID,
      email: 'dona@consultoria.com',
      firstName: 'Dona',
      plan: PlanTier.ENTERPRISE,
      planStatus: PlanStatus.ACTIVE,
      planExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      activeContextTeamId: null,
      ...overrides,
    }) as User;

  const makeTeam = (overrides: Partial<Team> = {}): Team =>
    ({
      id: TEAM_A,
      name: 'Time A',
      ownerId: OWNER_ID,
      members: [],
      ...overrides,
    }) as Team;

  beforeEach(async () => {
    seatCountQb = { getCount: jest.fn().mockResolvedValue(0) };
    const chainableQb = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
      getOne: jest.fn().mockResolvedValue(null),
      getCount: (): Promise<number> =>
        seatCountQb.getCount() as Promise<number>,
    };

    teamsRepository = {
      findOne: jest.fn(),
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((t: Partial<Team>) => t as Team),
      save: jest.fn((t: Team) =>
        Promise.resolve({ ...t, id: t.id ?? 'new-team-uuid' }),
      ),
    };
    teamMembersRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((m: Partial<TeamMember>) => m as TeamMember),
      save: jest.fn((m: TeamMember) =>
        Promise.resolve({ ...m, id: 'member-uuid' }),
      ),
      remove: jest.fn(),
      createQueryBuilder: jest.fn(() => chainableQb),
    };
    usersRepository = { update: jest.fn().mockResolvedValue(undefined) };
    mailService = { sendTeamInvite: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsService,
        { provide: getRepositoryToken(Team), useValue: teamsRepository },
        {
          provide: getRepositoryToken(TeamMember),
          useValue: teamMembersRepository,
        },
        {
          provide: getRepositoryToken(Vaga),
          useValue: { createQueryBuilder: jest.fn() },
        },
        { provide: getRepositoryToken(User), useValue: usersRepository },
        {
          provide: TeamContextHelper,
          useValue: {
            isOwnerOrManager: jest.fn().mockResolvedValue(true),
            getTeamUserIdsForTeam: jest.fn().mockResolvedValue([]),
          },
        },
        { provide: MailService, useValue: mailService },
        {
          provide: NotificationsService,
          useValue: {
            createForEmailIfExists: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<TeamsService>(TeamsService);
  });

  // ── createTeam ────────────────────────────────────────────────────────────

  it('cria o primeiro time com plano TEAM', async () => {
    const actor = makeUser({ plan: PlanTier.TEAM });
    teamsRepository.count.mockResolvedValue(0);
    teamsRepository.findOne.mockResolvedValue(
      makeTeam({ id: 'new-team-uuid' }),
    );

    const team = await service.createTeam(actor, { name: 'Minha Consultoria' });

    expect(team).toBeTruthy();
    expect(teamsRepository.save).toHaveBeenCalled();
    // Ativa o contexto no time recém-criado — sem isso o switcher não cairia nele.
    expect(usersRepository.update).toHaveBeenCalledWith(OWNER_ID, {
      activeContextTeamId: 'new-team-uuid',
    });
  });

  it('recusa o SEGUNDO time num plano TEAM (ENTERPRISE_REQUIRED)', async () => {
    const actor = makeUser({ plan: PlanTier.TEAM });
    teamsRepository.count.mockResolvedValue(1);

    await expect(
      service.createTeam(actor, { name: 'Segunda' }),
    ).rejects.toMatchObject({
      response: { code: 'ENTERPRISE_REQUIRED' },
    });
    expect(teamsRepository.save).not.toHaveBeenCalled();
  });

  it('permite N times no ENTERPRISE', async () => {
    const actor = makeUser({ plan: PlanTier.ENTERPRISE });
    teamsRepository.count.mockResolvedValue(3);
    teamsRepository.findOne.mockResolvedValue(
      makeTeam({ id: 'new-team-uuid' }),
    );

    await expect(
      service.createTeam(actor, { name: 'Quarta' }),
    ).resolves.toBeTruthy();
  });

  it('recusa criação com plano ENTERPRISE EXPIRADO (usa plano efetivo, não o cru)', async () => {
    const actor = makeUser({
      plan: PlanTier.ENTERPRISE,
      planStatus: PlanStatus.ACTIVE,
      planExpiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000), // ontem
    });

    await expect(
      service.createTeam(actor, { name: 'Zumbi' }),
    ).rejects.toMatchObject({
      response: { code: 'PLAN_TIER_REQUIRED' },
    });
  });

  it('recusa criação com planExpiresAt null (estado cosmético do bug B24)', async () => {
    const actor = makeUser({ plan: PlanTier.ENTERPRISE, planExpiresAt: null });

    await expect(
      service.createTeam(actor, { name: 'Cosmética' }),
    ).rejects.toThrow(ForbiddenException);
  });

  // ── invite: assentos POR CONTA ────────────────────────────────────────────

  it('conta assentos somando TODOS os times do dono (não só o time atuante)', async () => {
    const actor = makeUser({
      plan: PlanTier.TEAM,
      activeContextTeamId: TEAM_A,
    });
    const team = makeTeam();
    // resolveActingTeam → time do contexto ativo (ator é o owner)
    teamsRepository.findOne
      .mockResolvedValueOnce(team) // resolveActingTeamOrNull
      .mockResolvedValueOnce({ ...team, owner: actor }); // teamWithOwner

    // 4 membros espalhados entre os times do dono + o próprio dono = 5 = limite TEAM
    seatCountQb.getCount.mockResolvedValue(4);

    await expect(
      service.invite(actor, { email: 'novo@x.com', role: TeamRole.RECRUITER }),
    ).rejects.toMatchObject({
      response: { code: 'SEAT_LIMIT_REACHED', limit: 5, used: 5 },
    });
    expect(mailService.sendTeamInvite).not.toHaveBeenCalled();
  });

  it('permite convite quando ainda há assento livre na conta', async () => {
    const actor = makeUser({
      plan: PlanTier.TEAM,
      activeContextTeamId: TEAM_A,
    });
    const team = makeTeam();
    teamsRepository.findOne
      .mockResolvedValueOnce(team)
      .mockResolvedValueOnce({ ...team, owner: actor });
    seatCountQb.getCount.mockResolvedValue(2); // 2 membros + dono = 3 de 5

    await service.invite(actor, {
      email: 'novo@x.com',
      role: TeamRole.RECRUITER,
    });

    expect(teamMembersRepository.save).toHaveBeenCalled();
    expect(mailService.sendTeamInvite).toHaveBeenCalledWith(
      'novo@x.com',
      'Time A',
      expect.any(String),
      TeamRole.RECRUITER,
      expect.any(String),
    );
  });

  it('ENTERPRISE (-1) ignora o limite de assentos', async () => {
    const actor = makeUser({
      plan: PlanTier.ENTERPRISE,
      activeContextTeamId: TEAM_A,
    });
    const team = makeTeam();
    teamsRepository.findOne
      .mockResolvedValueOnce(team)
      .mockResolvedValueOnce({ ...team, owner: actor });

    await service.invite(actor, {
      email: 'ilimitado@x.com',
      role: TeamRole.MANAGER,
    });

    // Nem chega a contar assentos.
    expect(seatCountQb.getCount).not.toHaveBeenCalled();
    expect(teamMembersRepository.save).toHaveBeenCalled();
  });
});
