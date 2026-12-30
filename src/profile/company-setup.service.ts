import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  HunterVerificationStatus,
  User,
  UserPersona,
} from '../users/user.entity';
import { SetupCompanyDto } from './dto/setup-company.dto';
import { ProfileService } from './profile.service';

/** Prazo, desde a criação da conta, para concluir o cadastro como empresa. */
export const COMPANY_SETUP_WINDOW_HOURS = 24;

export type CompanySetupBlock =
  | 'ALREADY_COMPANY'
  | 'NOT_OAUTH_ACCOUNT'
  | 'PERSONA_ACTIVE'
  | 'HAS_ACTIVITY'
  | 'WINDOW_EXPIRED';

const BLOCK_MESSAGES: Record<CompanySetupBlock, string> = {
  ALREADY_COMPANY: 'Esta conta já é uma conta empresa.',
  NOT_OAUTH_ACCOUNT:
    'Esta conta não foi criada com Google ou LinkedIn. Para contratar, crie uma conta empresa com outro e-mail.',
  PERSONA_ACTIVE:
    'Este e-mail já tem uma conta de hunter ou profissional. Para contratar, crie uma conta empresa com outro e-mail.',
  HAS_ACTIVITY:
    'Esta conta já foi usada e não pode virar conta empresa. Para contratar, crie uma conta empresa com outro e-mail.',
  WINDOW_EXPIRED:
    'Este e-mail já tem uma conta no FechaVaga, criada há mais de um dia. Para contratar, crie uma conta empresa com outro e-mail.',
};

/**
 * `[tabela, coluna]` que prova uso da conta. Ficam de fora as linhas que o
 * sistema cria sozinho (tags padrão, cupom de indicação, template de pipeline,
 * sessões, notificações): elas existem mesmo em conta que ninguém usou.
 */
const ACTIVITY_SOURCES: ReadonlyArray<readonly [string, string]> = [
  ['vaga_applications', 'userId'],
  ['vaga_applications', 'submittedByHunterId'],
  ['hunter_interests', 'hunterUserId'],
  ['hunter_candidates', 'hunterId'],
  ['placements', 'hunterId'],
  ['portfolio_items', 'userId'],
  ['cvs', 'userId'],
  ['educations', 'userId'],
  ['saved_vagas', 'userId'],
  ['saved_filters', 'userId'],
  ['vagas', 'createdById'],
  ['companies', 'ownerId'],
  ['teams', 'ownerId'],
  ['team_members', 'userId'],
  ['subscriptions', 'userId'],
];

/**
 * Conclui como empresa um cadastro feito por Google/LinkedIn.
 *
 * O provedor OAuth não informa a persona nem o nome da empresa, então a conta
 * nasce sem persona (`AuthService.validateOAuthUser`) e o front pede os dados
 * logo depois do callback. A conversão é de mão única e só vale para conta
 * OAuth recém-criada, sem persona e sem uso — nunca para uma conta existente
 * que apenas entrou de novo pelo botão do Google.
 */
@Injectable()
export class CompanySetupService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly profileService: ProfileService,
  ) {}

  async getStatus(userId: string): Promise<{
    eligible: boolean;
    reason: CompanySetupBlock | null;
    message: string | null;
  }> {
    const user = await this.usersRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');

    const reason = await this.findBlock(user, this.usersRepository.manager);
    return {
      eligible: reason === null,
      reason,
      message: reason ? BLOCK_MESSAGES[reason] : null,
    };
  }

  async setup(userId: string, dto: SetupCompanyDto): Promise<Partial<User>> {
    const companyName = dto.companyName?.trim();
    if (!companyName) {
      throw new BadRequestException(
        'O nome da empresa é obrigatório para contas empresariais.',
      );
    }

    await this.usersRepository.manager.transaction(async (manager) => {
      // O lock serializa cliques repetidos e segura, até o commit, qualquer
      // INSERT que referencie este usuário por FK (candidatura, vaga etc.).
      const user = await manager.findOne(User, {
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('Usuário não encontrado.');

      const reason = await this.findBlock(user, manager);
      if (reason) {
        const body = { code: reason, message: BLOCK_MESSAGES[reason] };
        throw reason === 'ALREADY_COMPANY'
          ? new ConflictException(body)
          : new ForbiddenException(body);
      }

      await manager.update(User, userId, {
        isCompany: true,
        companyName,
        companyIndustry: dto.companyIndustry?.trim() || null,
        personas: [UserPersona.EMPRESA],
      });
    });

    return this.profileService.getMyProfile(userId);
  }

  /** Motivo que impede a conversão, ou `null` se a conta pode virar empresa. */
  private async findBlock(
    user: User,
    manager: EntityManager,
  ): Promise<CompanySetupBlock | null> {
    if (user.isCompany) return 'ALREADY_COMPANY';
    if (user.authProvider !== 'google' && user.authProvider !== 'linkedin') {
      return 'NOT_OAUTH_ACCOUNT';
    }
    if (user.personas?.length) return 'PERSONA_ACTIVE';
    if (
      (user.verificationStatus ?? HunterVerificationStatus.NONE) !==
        HunterVerificationStatus.NONE ||
      user.verificationDocs?.length
    ) {
      return 'HAS_ACTIVITY';
    }

    // A idade é calculada no banco: `createdAt` é `timestamp` sem fuso, e lido
    // no Node viria deslocado sempre que o fuso do processo não for o do banco.
    const activity = ACTIVITY_SOURCES.map(
      ([table, column]) =>
        `EXISTS (SELECT 1 FROM "${table}" x WHERE x."${column}" = u."id")`,
    ).join(' OR ');
    const rows: Array<{ isRecent: boolean; hasActivity: boolean }> =
      await manager.query(
        `SELECT u."createdAt" > NOW() - INTERVAL '${COMPANY_SETUP_WINDOW_HOURS} hours' AS "isRecent",
                (${activity}) AS "hasActivity"
           FROM "users" u
          WHERE u."id" = $1`,
        [user.id],
      );

    if (!rows[0]?.isRecent) return 'WINDOW_EXPIRED';
    if (rows[0].hasActivity) return 'HAS_ACTIVITY';
    return null;
  }
}
