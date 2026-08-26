import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { Team } from './team.entity';
import { TeamMember, TeamMemberStatus, TeamRole } from './team-member.entity';
import { User, PlanTier } from '../users/user.entity';
import { Vaga } from '../vagas/vaga.entity';
import { PLAN_SEAT_LIMITS, resolveEffectiveTier } from '../plans/plan-limits';
import { TeamContextHelper } from './team-context.helper';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification.entity';

/** Plans that unlock multi-user team functionality */
const TEAM_ALLOWED_PLANS: PlanTier[] = [PlanTier.TEAM, PlanTier.ENTERPRISE];

@Injectable()
export class TeamsService {
  constructor(
    @InjectRepository(Team)
    private teamsRepository: Repository<Team>,
    @InjectRepository(TeamMember)
    private teamMembersRepository: Repository<TeamMember>,
    @InjectRepository(Vaga)
    private vagasRepository: Repository<Vaga>,
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private teamContextHelper: TeamContextHelper,
    private mailService: MailService,
    private notificationsService: NotificationsService,
  ) {}

  /**
   * Throws ForbiddenException unless `actor` is the team OWNER or an ACTIVE
   * MANAGER of `team`.  Used to gate invite, removeMember (for RECRUITERs),
   * and setRecruiters operations.
   */
  private async assertOwnerOrManager(team: Team, actor: User): Promise<void> {
    const allowed = await this.teamContextHelper.isOwnerOrManager(team, actor);
    if (!allowed) {
      throw new ForbiddenException(
        'Apenas o proprietário ou gerente do time podem realizar esta ação.',
      );
    }
  }

  /**
   * Multi-time — resolve o time ATUANTE do usuário para os endpoints de
   * gestão deste módulo (espelho de TeamContextHelper.getTeamContext):
   *  1. `activeContextTeamId` setado e válido (owner ou membro ACTIVE) → esse time.
   *  2. Senão, o primeiro time possuído (createdAt ASC).
   *  3. Senão, a primeira membership ACTIVE.
   *  4. Senão → null. NUNCA cria time.
   */
  private async resolveActingTeamOrNull(user: User): Promise<Team | null> {
    if (user.activeContextTeamId) {
      const ctxTeam = await this.teamsRepository.findOne({
        where: { id: user.activeContextTeamId },
        relations: ['members'],
      });
      if (ctxTeam) {
        if (ctxTeam.ownerId === user.id) return ctxTeam;
        const isMember = await this.teamMembersRepository.findOne({
          where: {
            teamId: ctxTeam.id,
            userId: user.id,
            status: TeamMemberStatus.ACTIVE,
          },
        });
        if (isMember) return ctxTeam;
      }
      // Contexto inválido/obsoleto (time deletado ou saiu do time): cai nos
      // fallbacks, mesmo comportamento silencioso do getTeamContext.
    }

    const owned = await this.teamsRepository.find({
      where: { ownerId: user.id },
      relations: ['members'],
      order: { createdAt: 'ASC' },
      take: 1,
    });
    if (owned.length > 0) return owned[0];

    const activeMembership = await this.teamMembersRepository.findOne({
      where: { userId: user.id, status: TeamMemberStatus.ACTIVE },
      relations: ['team', 'team.members'],
    });
    return activeMembership?.team ?? null;
  }

  /** Como resolveActingTeamOrNull, mas 403 PLAN_TIER_REQUIRED quando não há time. */
  private async resolveActingTeam(user: User): Promise<Team> {
    const team = await this.resolveActingTeamOrNull(user);
    if (!team) {
      throw new ForbiddenException({
        code: 'PLAN_TIER_REQUIRED',
        requiredTiers: ['TEAM', 'ENTERPRISE'],
        message: 'Sua conta ainda não tem um time.',
      });
    }
    return team;
  }

  /**
   * Multi-time — criação EXPLÍCITA de um time (POST /me/teams).
   * 1º time: exige plano efetivo TEAM/ENTERPRISE. 2º+ time: exige ENTERPRISE.
   * Também ativa o contexto no novo time, para o front cair direto nele.
   */
  async createTeam(actor: User, dto: { name: string }): Promise<Team> {
    const tier = resolveEffectiveTier(actor);
    if (!TEAM_ALLOWED_PLANS.includes(tier)) {
      throw new ForbiddenException({
        code: 'PLAN_TIER_REQUIRED',
        requiredTiers: ['TEAM', 'ENTERPRISE'],
        message: 'Funcionalidade disponível apenas para planos Team e Enterprise.',
      });
    }

    const ownedCount = await this.teamsRepository.count({
      where: { ownerId: actor.id },
    });
    if (ownedCount >= 1 && tier !== PlanTier.ENTERPRISE) {
      throw new ForbiddenException({
        code: 'ENTERPRISE_REQUIRED',
        message: 'Possuir mais de um time é exclusivo do plano Enterprise.',
      });
    }

    const team = await this.teamsRepository.save(
      this.teamsRepository.create({
        name: dto.name.trim(),
        ownerId: actor.id,
      }),
    );

    await this.teamMembersRepository.save(
      this.teamMembersRepository.create({
        teamId: team.id,
        userId: actor.id,
        invitedEmail: null,
        role: TeamRole.OWNER,
        status: TeamMemberStatus.ACTIVE,
      }),
    );

    // Ativa o contexto no time recém-criado (mesma validação que o
    // setActiveContext do profile faria: o ator é o owner).
    await this.usersRepository.update(actor.id, {
      activeContextTeamId: team.id,
    });

    return this.teamsRepository.findOne({
      where: { id: team.id },
      relations: ['members'],
    }) as Promise<Team>;
  }

  /**
   * Returns the team context for the given user (GET /me/team):
   *  1. Time atuante via resolveActingTeamOrNull (segue activeContextTeamId).
   *  2. Otherwise, if the user has an effective TEAM/ENTERPRISE plan → create
   *     a new team seeded with the OWNER member row (compat "primeira visita"
   *     das páginas consultoria — TODO: remover o auto-create quando o
   *     WorkspaceSwitcher com criação explícita estiver em produção).
   *  3. Sem plano válido → throw 403 PLAN_TIER_REQUIRED.
   */
  async getOrCreateForUser(user: User): Promise<Team> {
    const existing = await this.resolveActingTeamOrNull(user);
    if (existing) return existing;

    // Create team if plan allows — plano EFETIVO (ACTIVE + não expirado),
    // não o campo cru: um plano expirado/cosmético não pode criar time.
    if (!TEAM_ALLOWED_PLANS.includes(resolveEffectiveTier(user))) {
      throw new ForbiddenException({
        code: 'PLAN_TIER_REQUIRED',
        requiredTiers: ['TEAM', 'ENTERPRISE'],
        message: 'Funcionalidade disponível apenas para planos Team e Enterprise.',
      });
    }

    return this.createTeam(user, {
      name: `Time de ${user.firstName ?? user.email}`,
    });
  }

  /**
   * Returns ALL teams accessible to the user: the one they own (if any) +
   * every team they are an ACTIVE member of. Used by the multi-context
   * switcher when a recruiter has been invited by multiple companies.
   *
   * Each entry includes the user's role inside that team.
   */
  async listAccessibleTeams(
    user: User,
  ): Promise<Array<{ id: string; name: string; ownerId: string; role: TeamRole }>> {
    const results = new Map<string, { id: string; name: string; ownerId: string; role: TeamRole }>();

    // Owned teams — multi-time: `find` (não findOne), um ENTERPRISE pode
    // possuir vários times.
    const ownedTeams = await this.teamsRepository.find({
      where: { ownerId: user.id },
      order: { createdAt: 'ASC' },
    });
    for (const ownedTeam of ownedTeams) {
      results.set(ownedTeam.id, {
        id: ownedTeam.id,
        name: ownedTeam.name,
        ownerId: ownedTeam.ownerId,
        role: TeamRole.OWNER,
      });
    }

    // Teams where user is an ACTIVE member (non-OWNER row)
    const memberships = await this.teamMembersRepository
      .createQueryBuilder('tm')
      .innerJoinAndSelect('tm.team', 'team')
      .where('tm.userId = :userId', { userId: user.id })
      .andWhere('tm.status = :status', { status: TeamMemberStatus.ACTIVE })
      .andWhere('tm.role != :ownerRole', { ownerRole: TeamRole.OWNER })
      .getMany();

    for (const m of memberships) {
      if (m.team && !results.has(m.team.id)) {
        results.set(m.team.id, {
          id: m.team.id,
          name: m.team.name,
          ownerId: m.team.ownerId,
          role: m.role,
        });
      }
    }

    return Array.from(results.values());
  }

  /**
   * Invites a new member to the user's team by email.
   *
   * Authorisation: only OWNER or MANAGER members can invite.
   * Seat limit: enforced against PLAN_SEAT_LIMITS; -1 = unlimited.
   */
  async invite(
    actor: User,
    dto: { email: string; role: TeamRole },
  ): Promise<TeamMember> {
    // Multi-time: age sobre o time ATUANTE (segue o switcher), nunca side-cria.
    const team = await this.resolveActingTeam(actor);

    // Assert actor is OWNER or MANAGER (delegates to TeamContextHelper)
    await this.assertOwnerOrManager(team, actor);

    // Seat limit check — always charged against the team owner's EFFECTIVE
    // plan (ACTIVE + não expirado). getOrCreateForUser guarantees `team` has
    // ownerId set; load owner if actor is a MANAGER (so we read the right tier).
    const teamWithOwner = await this.teamsRepository.findOne({
      where: { id: team.id },
      relations: ['owner'],
    });
    const ownerPlan: PlanTier = resolveEffectiveTier(
      teamWithOwner?.owner ?? actor,
    );
    const limit = PLAN_SEAT_LIMITS[ownerPlan];
    if (limit !== -1) {
      // Assentos são POR CONTA, agregados: soma os membros (ACTIVE+PENDING,
      // excluindo as linhas OWNER) de TODOS os times do dono do plano, +1 pelo
      // próprio dono (que ocupa um acesso uma única vez, mesmo com N times).
      // Antes o count era por time — com multi-time (ENTERPRISE→TEAM downgrade)
      // isso multiplicaria os assentos de graça.
      const memberCount = await this.teamMembersRepository
        .createQueryBuilder('m')
        .innerJoin('m.team', 't')
        .where('t.ownerId = :ownerId', { ownerId: team.ownerId })
        .andWhere('m.status IN (:...statuses)', {
          statuses: [TeamMemberStatus.ACTIVE, TeamMemberStatus.PENDING],
        })
        .andWhere('m.role != :ownerRole', { ownerRole: TeamRole.OWNER })
        .getCount();
      const usedCount = memberCount + 1;
      if (usedCount >= limit) {
        throw new ForbiddenException({
          code: 'SEAT_LIMIT_REACHED',
          used: usedCount,
          limit,
          message: 'Limite de vagas do time atingido. Faça upgrade para adicionar mais membros.',
        });
      }
    }

    // Prevent duplicate invites for the same email in this team
    const duplicate = await this.teamMembersRepository.findOne({
      where: { teamId: team.id, invitedEmail: dto.email },
    });
    if (duplicate) {
      throw new ForbiddenException('Este e-mail já foi convidado para o time.');
    }

    const inviteToken = randomBytes(24).toString('hex');
    const member = this.teamMembersRepository.create({
      teamId: team.id,
      userId: null,
      invitedEmail: dto.email,
      role: dto.role,
      status: TeamMemberStatus.PENDING,
      inviteToken,
    });

    const saved = await this.teamMembersRepository.save(member);

    // B7 — e-mail real via MailService (Resend; stub-log se sem RESEND_API_KEY).
    const inviterName =
      `${actor.firstName ?? ''} ${actor.lastName ?? ''}`.trim() || actor.email;
    await this.mailService.sendTeamInvite(
      dto.email,
      team.name,
      inviterName,
      dto.role,
      inviteToken,
    );

    void this.notificationsService.createForEmailIfExists(dto.email, {
      type: NotificationType.TEAM_INVITE,
      title: 'Convite para time',
      message: `${inviterName} convidou você para o time "${team.name}".`,
      // `/app/escolher-perfil` (link antigo) é a tela "Como você quer usar o
      // VitrinePro?" — pede para escolher persona, nada a ver com o convite, e
      // não dá nenhuma forma de aceitá-lo. `/app` cai no workspace da pessoa,
      // onde o WorkspaceSwitcher mostra os convites pendentes com aceitar/recusar.
      link: '/app',
      metadata: { teamId: team.id },
    });

    // Em produção não devolve o token no response — só chega ao convidado por e-mail.
    if (process.env.NODE_ENV === 'production') {
      const { inviteToken: _omit, ...safe } = saved as unknown as Record<
        string,
        unknown
      >;
      return safe as unknown as TeamMember;
    }
    return saved;
  }

  /**
   * Accepts an invite on behalf of the authenticated user.
   *
   * Matches on memberId + invitedEmail === user.email.
   * Marks the member ACTIVE and links their userId.
   */
  async acceptInvite(user: User, memberId: string): Promise<TeamMember> {
    const member = await this.teamMembersRepository.findOne({
      where: { id: memberId },
    });

    if (!member) throw new NotFoundException('Convite não encontrado.');

    if (!member.invitedEmail || member.invitedEmail.toLowerCase() !== user.email.toLowerCase()) {
      throw new ForbiddenException('Este convite não pertence ao seu e-mail.');
    }

    if (member.status === TeamMemberStatus.ACTIVE) {
      throw new ForbiddenException('Convite já foi aceito.');
    }

    member.userId = user.id;
    member.status = TeamMemberStatus.ACTIVE;

    return this.teamMembersRepository.save(member);
  }

  /**
   * B7 — Público (sem auth): dados básicos do convite para renderizar a
   * página `/convite/[token]` antes do usuário logar/cadastrar.
   * Não vaza nada sensível: só nome do time, papel e e-mail convidado.
   */
  async getPublicInvite(token: string): Promise<{
    teamName: string;
    role: TeamRole;
    invitedEmail: string;
    status: TeamMemberStatus;
  }> {
    const member = await this.teamMembersRepository
      .createQueryBuilder('m')
      .addSelect('m.inviteToken')
      .innerJoinAndSelect('m.team', 'team')
      .where('m.inviteToken = :token', { token })
      .getOne();

    if (!member) {
      throw new NotFoundException('Convite não encontrado ou já utilizado.');
    }

    return {
      teamName: member.team.name,
      role: member.role,
      invitedEmail: member.invitedEmail ?? '',
      status: member.status,
    };
  }

  /**
   * B7 — Aceita um convite pelo token emailado (página pública `/convite/[token]`).
   * Requer usuário autenticado com o MESMO e-mail do convite (login/cadastro
   * acontece antes, no front, com `redirect` de volta para cá).
   * Token é de uso único — limpo após aceite.
   */
  async acceptInviteByToken(user: User, token: string): Promise<TeamMember> {
    const member = await this.teamMembersRepository
      .createQueryBuilder('m')
      .addSelect('m.inviteToken')
      .where('m.inviteToken = :token', { token })
      .getOne();

    if (!member) {
      throw new NotFoundException('Convite não encontrado ou já utilizado.');
    }
    if (
      !member.invitedEmail ||
      member.invitedEmail.toLowerCase() !== user.email.toLowerCase()
    ) {
      throw new ForbiddenException('Este convite não pertence ao seu e-mail.');
    }
    if (member.status === TeamMemberStatus.ACTIVE) {
      throw new ForbiddenException('Convite já foi aceito.');
    }

    member.userId = user.id;
    member.status = TeamMemberStatus.ACTIVE;
    member.inviteToken = null;

    return this.teamMembersRepository.save(member);
  }

  /**
   * Removes a member from the team.
   *
   * Permission matrix:
   *  - OWNER  → can remove any MANAGER or RECRUITER row.
   *  - MANAGER → can remove RECRUITER rows only; cannot remove OWNER or other MANAGERs.
   *  - RECRUITER → cannot remove anyone.
   *
   * Neither OWNER nor MANAGER rows can be self-removed (use team dissolution for that).
   */
  async removeMember(actor: User, memberId: string): Promise<void> {
    const team = await this.resolveActingTeam(actor);

    // Resolve actor's role in this team
    const actorMember = await this.teamMembersRepository.findOne({
      where: { teamId: team.id, userId: actor.id, status: TeamMemberStatus.ACTIVE },
    });

    const actorIsOwner = actorMember?.role === TeamRole.OWNER;
    const actorIsManager = actorMember?.role === TeamRole.MANAGER;

    if (!actorIsOwner && !actorIsManager) {
      throw new ForbiddenException(
        'Apenas o proprietário ou gerente podem remover membros.',
      );
    }

    const target = await this.teamMembersRepository.findOne({
      where: { id: memberId, teamId: team.id },
    });
    if (!target) throw new NotFoundException('Membro não encontrado.');

    // Nobody can remove the OWNER row
    if (target.role === TeamRole.OWNER) {
      throw new ForbiddenException('Não é possível remover o proprietário do time.');
    }

    // MANAGER can only remove RECRUITERs — not other MANAGERs
    if (actorIsManager && target.role === TeamRole.MANAGER) {
      throw new ForbiddenException(
        'Gerentes podem remover apenas recrutadores. Somente o proprietário pode remover outros gerentes.',
      );
    }

    // T-T06 — "as vagas de {nome} continuam no time; processos dele serão
    // reatribuídos a você" (cópia do design-spec, modal de remoção). As vagas
    // em si NUNCA são deletadas/desvinculadas do time (createdById/companyId
    // não mudam) — só o campo assignedToId (responsável) é transferido para
    // quem executou a remoção, preservando o processo em andamento.
    if (target.userId) {
      // Escopo: só vagas DESTE time (o mesmo membro pode pertencer a mais de
      // um time) — usa a mesma regra de "vaga do time" do resto do backend
      // (vaga.teamId, ou a company do time nas vagas legadas).
      await this.vagasRepository
        .createQueryBuilder()
        .update(Vaga)
        .set({ assignedToId: actor.id })
        .where('assignedToId = :removedUserId', { removedUserId: target.userId })
        .andWhere(
          // Multi-time: escopo por vagas.teamId (+ companies.teamId para
          // vagas legadas). `createdById` não desempata entre times do mesmo
          // dono, então saiu do predicado.
          '("teamId" = :teamId OR "companyId" IN (SELECT id FROM companies WHERE "teamId" = :teamId))',
          { teamId: team.id },
        )
        .execute();
    }

    await this.teamMembersRepository.remove(target);
  }

  /**
   * Updates the role of a team member.
   *
   * Only the OWNER can change roles (MANAGER ↔ RECRUITER).
   * MANAGER cannot promote anyone — role management is exclusively owner-gated.
   * The OWNER's own role row is immutable.
   * Cannot assign TeamRole.OWNER to any member via this endpoint.
   */
  async updateMemberRole(
    actor: User,
    memberId: string,
    role: TeamRole,
  ): Promise<TeamMember> {
    const team = await this.resolveActingTeam(actor);

    // Only OWNER can change roles — MANAGER is explicitly excluded
    const actorMember = await this.teamMembersRepository.findOne({
      where: { teamId: team.id, userId: actor.id, status: TeamMemberStatus.ACTIVE },
    });
    if (!actorMember || actorMember.role !== TeamRole.OWNER) {
      throw new ForbiddenException('Apenas o proprietário pode alterar funções de membros.');
    }

    // Prevent assigning the OWNER role through this endpoint
    if (role === TeamRole.OWNER) {
      throw new ForbiddenException('Não é possível atribuir a função de proprietário.');
    }

    const target = await this.teamMembersRepository.findOne({
      where: { id: memberId, teamId: team.id },
    });
    if (!target) throw new NotFoundException('Membro não encontrado.');

    if (target.role === TeamRole.OWNER) {
      throw new ForbiddenException('Não é possível alterar a função do proprietário do time.');
    }

    target.role = role;
    return this.teamMembersRepository.save(target);
  }

  /**
   * Lists pending invites addressed to the authenticated user's email,
   * with team name eagerly joined so the frontend can show context.
   */
  async listPendingInvitesForUser(user: User): Promise<TeamMember[]> {
    return this.teamMembersRepository.find({
      where: {
        invitedEmail: user.email,
        status: TeamMemberStatus.PENDING,
      },
      relations: ['team'],
      order: { joinedAt: 'DESC' },
    });
  }

  /**
   * Rejects an invite addressed to the authenticated user.
   * Removes the pending member row.
   */
  async rejectInvite(user: User, memberId: string): Promise<void> {
    const member = await this.teamMembersRepository.findOne({
      where: { id: memberId },
    });
    if (!member) throw new NotFoundException('Convite não encontrado.');
    if (!member.invitedEmail || member.invitedEmail.toLowerCase() !== user.email.toLowerCase()) {
      throw new ForbiddenException('Este convite não pertence ao seu e-mail.');
    }
    if (member.status !== TeamMemberStatus.PENDING) {
      throw new ForbiddenException('Convite já foi processado.');
    }
    await this.teamMembersRepository.remove(member);
  }

  /**
   * T-T01/T-T08 — Updates the consultoria's public profile (name, logo, CNPJ, bio).
   * Only the OWNER may edit these fields.
   */
  async updateProfile(
    actor: User,
    dto: { name?: string; logoUrl?: string; cnpj?: string; bio?: string },
  ): Promise<Team> {
    const team = await this.resolveActingTeam(actor);

    if (team.ownerId !== actor.id) {
      throw new ForbiddenException(
        'Apenas o proprietário pode editar o perfil da consultoria.',
      );
    }

    if (dto.name !== undefined) team.name = dto.name;
    if (dto.logoUrl !== undefined) team.logoUrl = dto.logoUrl || null;
    if (dto.cnpj !== undefined) team.cnpj = dto.cnpj || null;
    if (dto.bio !== undefined) team.bio = dto.bio || null;

    return this.teamsRepository.save(team);
  }

  /**
   * Lists all members of the team that the user belongs to (owned or as a member).
   * Eagerly joins the user relation (selecting safe columns) so the frontend
   * can render owner names and pending email addresses in the same list.
   */
  async listMembers(user: User): Promise<TeamMember[]> {
    // Mantém o getOrCreateForUser (compat primeira-visita das páginas
    // consultoria) — a resolução interna já segue o activeContextTeamId.
    const team = await this.getOrCreateForUser(user);

    return this.teamMembersRepository
      .createQueryBuilder('m')
      .leftJoin('m.user', 'u')
      .addSelect(['u.id', 'u.firstName', 'u.lastName', 'u.email', 'u.username', 'u.avatarUrl'])
      .where('m.teamId = :teamId', { teamId: team.id })
      .orderBy('m.joinedAt', 'ASC')
      .getMany();
  }
}
