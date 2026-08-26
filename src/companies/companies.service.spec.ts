import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { CompaniesService } from './companies.service';
import { Company } from './company.entity';
import { TeamMember, TeamRole } from '../teams/team-member.entity';
import { TeamContextHelper, TeamContext } from '../teams/team-context.helper';
import { Team } from '../teams/team.entity';
import { User, PlanTier, PlanStatus } from '../users/user.entity';

/**
 * Escopo de clientes por TIME (multi-time).
 *
 * Antes a carteira era resolvida por `ownerId` — com uma conta ENTERPRISE
 * possuindo dois times, o Time A enxergava (e podia editar) os clientes do
 * Time B. Agora `teamId` é a chave sempre que há contexto de time.
 */
describe('CompaniesService — escopo por time', () => {
  let service: CompaniesService;
  let companiesRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let teamContextHelper: { getTeamContext: jest.Mock };

  const OWNER_ID = 'owner-uuid';
  const TEAM_A = 'team-a';
  const TEAM_B = 'team-b';

  const owner = {
    id: OWNER_ID,
    plan: PlanTier.ENTERPRISE,
    planStatus: PlanStatus.ACTIVE,
    planExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  } as User;

  const ctxFor = (
    teamId: string | null,
    role: TeamRole | null = TeamRole.OWNER,
  ): TeamContext => ({
    team: teamId ? ({ id: teamId, ownerId: OWNER_ID } as Team) : null,
    role: teamId ? role : null,
    quotaOwner: owner,
  });

  beforeEach(async () => {
    companiesRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((c: Partial<Company>) => c as Company),
      save: jest.fn((c: Company) => Promise.resolve(c)),
    };
    teamContextHelper = { getTeamContext: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompaniesService,
        { provide: getRepositoryToken(Company), useValue: companiesRepository },
        {
          provide: getRepositoryToken(TeamMember),
          useValue: { find: jest.fn() },
        },
        { provide: getRepositoryToken(User), useValue: { find: jest.fn() } },
        { provide: TeamContextHelper, useValue: teamContextHelper },
      ],
    }).compile();

    service = module.get<CompaniesService>(CompaniesService);
  });

  it('lista a carteira do TIME ATIVO (teamId), não a do dono', async () => {
    teamContextHelper.getTeamContext.mockResolvedValue(ctxFor(TEAM_A));

    await service.listMine(owner);

    expect(companiesRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: TEAM_A } }),
    );
  });

  it('sem contexto de time, lista os clientes do próprio dono', async () => {
    teamContextHelper.getTeamContext.mockResolvedValue(ctxFor(null));

    await service.listMine(owner);

    expect(companiesRepository.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId: OWNER_ID } }),
    );
  });

  it('carimba teamId ao criar um cliente em contexto de time', async () => {
    teamContextHelper.getTeamContext.mockResolvedValue(ctxFor(TEAM_A));

    await service.create(owner, { name: 'Cliente Novo' });

    expect(companiesRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: OWNER_ID, teamId: TEAM_A }),
    );
  });

  it('404 ao abrir um cliente de OUTRO time do mesmo dono (o vazamento antigo)', async () => {
    teamContextHelper.getTeamContext.mockResolvedValue(ctxFor(TEAM_A));
    companiesRepository.findOne.mockResolvedValue({
      id: 'c1',
      ownerId: OWNER_ID, // mesmo dono...
      teamId: TEAM_B, // ...mas carteira do outro time
      assignedRecruiters: [],
    } as unknown as Company);

    await expect(service.findOne('c1', owner)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('abre normalmente um cliente do time ativo', async () => {
    teamContextHelper.getTeamContext.mockResolvedValue(ctxFor(TEAM_A));
    companiesRepository.findOne.mockResolvedValue({
      id: 'c1',
      ownerId: OWNER_ID,
      teamId: TEAM_A,
      assignedRecruiters: [],
    } as unknown as Company);

    await expect(service.findOne('c1', owner)).resolves.toMatchObject({
      id: 'c1',
    });
  });

  it('plano expirado é tratado como FREE e bloqueia o recurso', async () => {
    const expirado = {
      ...owner,
      planExpiresAt: new Date(Date.now() - 1000),
    } as User;
    teamContextHelper.getTeamContext.mockResolvedValue({
      ...ctxFor(TEAM_A),
      quotaOwner: expirado,
    });

    await expect(service.listMine(expirado)).rejects.toThrow(
      'Recurso disponível apenas para planos Team e Enterprise.',
    );
  });
});
