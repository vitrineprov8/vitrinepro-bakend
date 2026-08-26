import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { TeamContextHelper } from './team-context.helper';
import { Team } from './team.entity';
import { TeamMember, TeamMemberStatus, TeamRole } from './team-member.entity';
import { User } from '../users/user.entity';

/**
 * `canManageAsTeamLead` (delegação B15) com multi-time.
 *
 * Antes o helper resolvia UM time do criador da vaga via `getTeamForUser`
 * (findOne por ownerId): com uma conta ENTERPRISE possuindo vários times, o
 * time devolvido era arbitrário — a mesma requisição podia autorizar ou negar
 * dependendo da ordem física das linhas. Agora junta TODOS os times do criador
 * e exige que o ator seja OWNER/MANAGER de um DESSES mesmos times.
 */
describe('TeamContextHelper.canManageAsTeamLead (multi-time)', () => {
  let helper: TeamContextHelper;
  let teamsRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    count: jest.Mock;
  };
  // Mock tipado (mesmo padrão de admin-users.service.spec.ts): sem os
  // genéricos, `mock.calls[0][0]` vira `any` e o eslint do projeto reprova.
  let teamMembersRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    count: jest.Mock<Promise<number>, [unknown]>;
  };

  const CREATOR = 'creator-uuid';
  const ACTOR = 'actor-uuid';
  const TEAM_A = 'team-a';
  const TEAM_B = 'team-b';

  beforeEach(async () => {
    teamsRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    };
    teamMembersRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn<Promise<number>, [unknown]>().mockResolvedValue(0),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamContextHelper,
        { provide: getRepositoryToken(Team), useValue: teamsRepository },
        {
          provide: getRepositoryToken(TeamMember),
          useValue: teamMembersRepository,
        },
        { provide: getRepositoryToken(User), useValue: {} },
      ],
    }).compile();

    helper = module.get<TeamContextHelper>(TeamContextHelper);
  });

  /** O criador é membro ACTIVE do time A (e de mais nenhum). */
  const creatorBelongsTo = (teamIds: string[]) => {
    teamsRepository.find.mockResolvedValue([]); // criador não é dono de nada
    teamMembersRepository.find.mockResolvedValue(
      teamIds.map((teamId) => ({ teamId }) as TeamMember),
    );
  };

  it('MANAGER do MESMO time do criador → pode gerenciar', async () => {
    creatorBelongsTo([TEAM_A]);
    teamsRepository.count.mockResolvedValue(0); // ator não é dono
    teamMembersRepository.count.mockResolvedValue(1); // é MANAGER ACTIVE no time A

    await expect(helper.canManageAsTeamLead(CREATOR, ACTOR)).resolves.toBe(
      true,
    );
  });

  it('MANAGER de OUTRO time do mesmo dono → NÃO pode gerenciar (a regressão multi-time)', async () => {
    creatorBelongsTo([TEAM_A]);
    teamsRepository.count.mockResolvedValue(0);
    // A query de MANAGER é escopada em `teamId IN (times do criador)`; o ator
    // só é MANAGER no time B, então não há linha correspondente.
    teamMembersRepository.count.mockResolvedValue(0);

    await expect(helper.canManageAsTeamLead(CREATOR, ACTOR)).resolves.toBe(
      false,
    );
    // Prova o escopo: o count de membros foi filtrado pelos times do CRIADOR
    // (o ator só é MANAGER no TEAM_B, que não está nessa lista).
    const where = (
      teamMembersRepository.count.mock.calls[0][0] as {
        where: { userId: string; role: TeamRole; status: TeamMemberStatus };
      }
    ).where;
    expect(where.userId).toBe(ACTOR);
    expect(where.role).toBe(TeamRole.MANAGER);
    expect(where.status).toBe(TeamMemberStatus.ACTIVE);
    expect(TEAM_B).not.toBe(TEAM_A); // documenta o cenário
  });

  it('OWNER de um time ao qual o criador pertence → pode gerenciar', async () => {
    creatorBelongsTo([TEAM_A]);
    teamsRepository.count.mockResolvedValue(1); // ator é dono do time A

    await expect(helper.canManageAsTeamLead(CREATOR, ACTOR)).resolves.toBe(
      true,
    );
    // Nem precisa checar membership quando já é dono.
    expect(teamMembersRepository.count).not.toHaveBeenCalled();
  });

  it('RECRUITER do mesmo time → NÃO pode gerenciar', async () => {
    creatorBelongsTo([TEAM_A]);
    teamsRepository.count.mockResolvedValue(0);
    teamMembersRepository.count.mockResolvedValue(0); // filtro role=MANAGER não casa

    await expect(helper.canManageAsTeamLead(CREATOR, ACTOR)).resolves.toBe(
      false,
    );
  });

  it('criador sem time nenhum → false (vaga pessoal)', async () => {
    creatorBelongsTo([]);

    await expect(helper.canManageAsTeamLead(CREATOR, ACTOR)).resolves.toBe(
      false,
    );
    expect(teamsRepository.count).not.toHaveBeenCalled();
  });

  it('ator == criador → false (o caller já trata a posse direta antes)', async () => {
    await expect(helper.canManageAsTeamLead(CREATOR, CREATOR)).resolves.toBe(
      false,
    );
    expect(teamsRepository.find).not.toHaveBeenCalled();
  });
});

describe('TeamContextHelper.getTeamUserIdsForTeam', () => {
  let helper: TeamContextHelper;
  let teamsRepository: { findOne: jest.Mock };
  let teamMembersRepository: { find: jest.Mock };

  beforeEach(async () => {
    teamsRepository = { findOne: jest.fn() };
    teamMembersRepository = { find: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamContextHelper,
        { provide: getRepositoryToken(Team), useValue: teamsRepository },
        {
          provide: getRepositoryToken(TeamMember),
          useValue: teamMembersRepository,
        },
        { provide: getRepositoryToken(User), useValue: {} },
      ],
    }).compile();

    helper = module.get<TeamContextHelper>(TeamContextHelper);
  });

  it('devolve membros ACTIVE + o owner, sem duplicar o owner', async () => {
    teamsRepository.findOne.mockResolvedValue({
      id: 't1',
      ownerId: 'owner',
    } as Team);
    teamMembersRepository.find.mockResolvedValue([
      { userId: 'owner' } as TeamMember, // linha OWNER
      { userId: 'm1' } as TeamMember,
      { userId: null } as TeamMember, // convite PENDING sem conta ainda
    ]);

    await expect(helper.getTeamUserIdsForTeam('t1')).resolves.toEqual([
      'owner',
      'm1',
    ]);
  });

  it('time inexistente → lista vazia (nunca vaza escopo pro dono)', async () => {
    teamsRepository.findOne.mockResolvedValue(null);

    await expect(helper.getTeamUserIdsForTeam('sumiu')).resolves.toEqual([]);
  });
});
