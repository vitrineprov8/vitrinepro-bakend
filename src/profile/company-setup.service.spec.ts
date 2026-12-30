import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import {
  HunterVerificationStatus,
  User,
  UserPersona,
} from '../users/user.entity';
import { CompanySetupService } from './company-setup.service';
import { SetupCompanyDto } from './dto/setup-company.dto';
import { ProfileService } from './profile.service';

/**
 * Cadastro como empresa via Google/LinkedIn: a conta nasce sem persona e só
 * vira empresa se for OAuth, recém-criada, sem persona e sem uso. Os casos de
 * recusa protegem contas existentes, que entram pelo mesmo botão do Google.
 */
describe('CompanySetupService', () => {
  const USER_ID = 'user-uuid';
  const dto: SetupCompanyDto = {
    companyName: '  Acme Ltda  ',
    companyIndustry: 'tecnologia',
  };

  let user: User | null;
  let dbState: { isRecent: boolean; hasActivity: boolean };
  let manager: {
    findOne: jest.Mock;
    update: jest.Mock;
    query: jest.Mock;
    transaction: jest.Mock;
  };
  let service: CompanySetupService;

  const makeUser = (overrides: Partial<User> = {}): User =>
    ({
      id: USER_ID,
      authProvider: 'google',
      isCompany: false,
      personas: null,
      verificationStatus: HunterVerificationStatus.NONE,
      verificationDocs: null,
      ...overrides,
    }) as User;

  beforeEach(() => {
    user = makeUser();
    dbState = { isRecent: true, hasActivity: false };
    manager = {
      findOne: jest.fn(() => Promise.resolve(user)),
      update: jest.fn((_entity: unknown, _id: string, patch: Partial<User>) => {
        Object.assign(user as User, patch);
        return Promise.resolve();
      }),
      query: jest.fn(() => Promise.resolve([dbState])),
      transaction: jest.fn((run: (m: unknown) => unknown) => run(manager)),
    };
    service = new CompanySetupService(
      {
        manager,
        findOne: jest.fn(() => Promise.resolve(user)),
      } as unknown as Repository<User>,
      {
        getMyProfile: jest.fn(() => Promise.resolve(user)),
      } as unknown as ProfileService,
    );
  });

  const expectBlocked = async (
    code: string,
    exception: new (...args: any[]) => Error = ForbiddenException,
  ) => {
    await expect(service.getStatus(USER_ID)).resolves.toMatchObject({
      eligible: false,
      reason: code,
      message: expect.any(String) as string,
    });
    const error = await service.setup(USER_ID, dto).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(exception);
    expect((error as ForbiddenException).getResponse()).toMatchObject({ code });
    expect(manager.update).not.toHaveBeenCalled();
  };

  it.each(['google', 'linkedin'] as const)(
    'converte conta %s recém-criada e sem uso em empresa',
    async (authProvider) => {
      user = makeUser({ authProvider });

      await expect(service.getStatus(USER_ID)).resolves.toEqual({
        eligible: true,
        reason: null,
        message: null,
      });
      await expect(service.setup(USER_ID, dto)).resolves.toMatchObject({
        isCompany: true,
        companyName: 'Acme Ltda',
        companyIndustry: 'tecnologia',
        personas: [UserPersona.EMPRESA],
      });
    },
  );

  it('aceita setor vazio, gravando null', async () => {
    await service.setup(USER_ID, { companyName: 'Acme' });
    expect(user?.companyIndustry).toBeNull();
  });

  it('trava a linha do usuário antes de avaliar as regras', async () => {
    await service.setup(USER_ID, dto);
    expect(manager.findOne).toHaveBeenCalledWith(
      User,
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
  });

  it('exige o nome da empresa', async () => {
    await expect(
      service.setup(USER_ID, { companyName: '   ' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('o DTO recusa nome ausente ou em branco e apara os espaços', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const run = (value: unknown) =>
      pipe.transform(value, { type: 'body', metatype: SetupCompanyDto });

    await expect(run({})).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ companyName: '  ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(run({ companyName: ' Acme ' })).resolves.toMatchObject({
      companyName: 'Acme',
    });
  });

  it('recusa quem já é empresa, sem sobrescrever os dados', async () => {
    user = makeUser({ isCompany: true, companyName: 'Original' });
    await expectBlocked('ALREADY_COMPANY', ConflictException);
    expect(user.companyName).toBe('Original');
  });

  it.each(['local', null] as const)(
    'recusa conta que não é OAuth (%s)',
    async (authProvider) => {
      user = makeUser({ authProvider });
      await expectBlocked('NOT_OAUTH_ACCOUNT');
    },
  );

  it.each([UserPersona.HUNTER, UserPersona.CANDIDATO])(
    'recusa conta com persona %s',
    async (persona) => {
      user = makeUser({ personas: [persona] });
      await expectBlocked('PERSONA_ACTIVE');
    },
  );

  it('recusa conta antiga, mesmo sem persona e sem uso', async () => {
    dbState = { isRecent: false, hasActivity: false };
    await expectBlocked('WINDOW_EXPIRED');
  });

  it('recusa conta recém-criada que já tem atividade', async () => {
    dbState = { isRecent: true, hasActivity: true };
    await expectBlocked('HAS_ACTIVITY');
  });

  it('recusa conta que pediu verificação de hunter', async () => {
    user = makeUser({ verificationStatus: HunterVerificationStatus.PENDING });
    await expectBlocked('HAS_ACTIVITY');
  });

  it('404 se o usuário não existe', async () => {
    user = null;
    await expect(service.getStatus(USER_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.setup(USER_ID, dto)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
