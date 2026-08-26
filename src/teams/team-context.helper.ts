import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Team } from './team.entity';
import { TeamMember, TeamMemberStatus, TeamRole } from './team-member.entity';
import { User } from '../users/user.entity';

export interface TeamContext {
  team: Team | null;
  role: TeamRole | null;
  quotaOwner: User;
}

@Injectable()
export class TeamContextHelper {
  constructor(
    @InjectRepository(Team)
    private teamsRepository: Repository<Team>,
    @InjectRepository(TeamMember)
    private teamMembersRepository: Repository<TeamMember>,
    @InjectRepository(User)
    private usersRepository: Repository<User>,
  ) {}

  async getTeamContext(user: User): Promise<TeamContext> {
    if (!user.activeContextTeamId) {
      return { team: null, role: null, quotaOwner: user };
    }

    const targetTeamId = user.activeContextTeamId;

    const ownedTeam = await this.teamsRepository.findOne({
      where: { id: targetTeamId, ownerId: user.id },
    });
    if (ownedTeam) {
      return { team: ownedTeam, role: TeamRole.OWNER, quotaOwner: user };
    }

    const membership = await this.teamMembersRepository
      .createQueryBuilder('tm')
      .innerJoinAndSelect('tm.team', 'team')
      .innerJoinAndSelect('team.owner', 'owner')
      .where('tm.userId = :userId', { userId: user.id })
      .andWhere('tm.teamId = :teamId', { teamId: targetTeamId })
      .andWhere('tm.status = :status', { status: TeamMemberStatus.ACTIVE })
      .andWhere('tm.role != :ownerRole', { ownerRole: TeamRole.OWNER })
      .getOne();

    if (membership?.team) {
      return {
        team: membership.team,
        role: membership.role,
        quotaOwner: membership.team.owner,
      };
    }

    return { team: null, role: null, quotaOwner: user };
  }

  async isOwnerOrManager(team: Team, user: User): Promise<boolean> {
    if (team.ownerId === user.id) return true;

    const member = await this.teamMembersRepository.findOne({
      where: {
        teamId: team.id,
        userId: user.id,
        status: TeamMemberStatus.ACTIVE,
        role: TeamRole.MANAGER,
      },
    });

    return member !== null;
  }

  /**
   * ⚠️ Resolve UM time do usuário (primeiro owned, senão primeira membership
   * ACTIVE) — com multi-time (ENTERPRISE) o resultado é ARBITRÁRIO entre os
   * times possuídos. Só é seguro quando qualquer time serve porque a resposta
   * derivada é a mesma (ex.: `resolveInvoiceCompanyId`, que só quer o
   * `ownerId` — igual em todos os times do mesmo dono). Para escopo de dados
   * ou autorização use `getTeamContext`/`getTeamIdsForUser`, nunca este.
   */
  async getTeamForUser(userId: string): Promise<Team | null> {
    const ownedTeam = await this.teamsRepository.findOne({
      where: { ownerId: userId },
    });
    if (ownedTeam) return ownedTeam;

    const membership = await this.teamMembersRepository
      .createQueryBuilder('tm')
      .innerJoinAndSelect('tm.team', 'team')
      .where('tm.userId = :userId', { userId })
      .andWhere('tm.status = :status', { status: TeamMemberStatus.ACTIVE })
      .getOne();

    return membership?.team ?? null;
  }

  /** Todos os ids de time onde o usuário é OWNER ou membro ACTIVE. */
  async getTeamIdsForUser(userId: string): Promise<string[]> {
    const [owned, memberships] = await Promise.all([
      this.teamsRepository.find({ where: { ownerId: userId }, select: ['id'] }),
      this.teamMembersRepository.find({
        where: { userId, status: TeamMemberStatus.ACTIVE },
        select: ['teamId'],
      }),
    ]);
    return [
      ...new Set([...owned.map((t) => t.id), ...memberships.map((m) => m.teamId)]),
    ];
  }

  /**
   * B15 — delegação de team-lead, multi-time safe: junta TODOS os times aos
   * quais o criador da vaga pertence (como OWNER ou membro ACTIVE) e verifica
   * se o ator é OWNER ou MANAGER ACTIVE de algum DESSES MESMOS times.
   * (Antes resolvia um único time via `getTeamForUser` — não-determinístico
   * quando uma conta pode possuir vários times.)
   */
  async canManageAsTeamLead(
    vagaCreatorId: string,
    actorId: string,
  ): Promise<boolean> {
    if (!vagaCreatorId || vagaCreatorId === actorId) return false;

    const teamIds = await this.getTeamIdsForUser(vagaCreatorId);
    if (teamIds.length === 0) return false;

    const ownsOne = await this.teamsRepository.count({
      where: { id: In(teamIds), ownerId: actorId },
    });
    if (ownsOne > 0) return true;

    const managerRows = await this.teamMembersRepository.count({
      where: {
        teamId: In(teamIds),
        userId: actorId,
        status: TeamMemberStatus.ACTIVE,
        role: TeamRole.MANAGER,
      },
    });
    return managerRows > 0;
  }

  /**
   * Ids de usuário (membros ACTIVE + owner) de UM time específico. Substitui
   * o antigo `getTeamUserIds(ownerId)`, que resolvia "o" time do dono e
   * quebra com multi-time — escopo de dados é sempre por time atuante.
   */
  async getTeamUserIdsForTeam(teamId: string): Promise<string[]> {
    const team = await this.teamsRepository.findOne({
      where: { id: teamId },
      select: ['id', 'ownerId'],
    });
    if (!team) return [];

    const members = await this.teamMembersRepository.find({
      where: { teamId, status: TeamMemberStatus.ACTIVE },
      select: ['userId'],
    });

    const ids = members
      .map((m) => m.userId)
      .filter((id): id is string => id !== null);

    if (!ids.includes(team.ownerId)) ids.push(team.ownerId);

    return ids;
  }
}
