import {
  BadGatewayException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Not, Repository } from 'typeorm';
import { AdminAuditAction } from '../admin-audit-log/admin-audit-log.entity';
import { AdminAuditLogService } from '../admin-audit-log/admin-audit-log.service';
import { paginate } from '../common/paginate.helper';
import type { RadarQueryDto } from '../vagas/dto/radar-query.dto';
import {
  ListExternalVagasDto,
  UpdateRegionDto,
} from './dto/external-vagas.dto';
import { ExternalVagaRegion } from './external-vaga-region.entity';
import { ExternalVaga } from './external-vaga.entity';
import {
  ExternalJob,
  fetchGupyPage,
  GUPY_SOURCE,
  pickBalanced,
  REGIONS,
  RegionDefinition,
  SEARCH_TERMS,
} from './gupy.source';

/** Sem confirmação da origem por 3 dias, a vaga some: pode já ter fechado. */
const MAX_AGE_SQL = `NOW() - INTERVAL '3 days'`;
const MAX_PAGES_PER_TERM = 4;
const MAX_PER_COMPANY = 3;
const DELAY_BETWEEN_REQUESTS_MS = 300;

/** Formato que o card de vaga do frontend entende. */
export interface PublicExternalVaga {
  id: string;
  title: string;
  slug: null;
  description: '';
  location: string;
  type: ExternalVaga['type'];
  workMode: ExternalVaga['workMode'];
  segment: ExternalVaga['segment'];
  publishedAt: Date;
  allowHunters: false;
  external: { url: string; companyName: string; source: string };
}

@Injectable()
export class ExternalVagasService {
  private readonly logger = new Logger(ExternalVagasService.name);
  private readonly syncing = new Set<string>();

  constructor(
    @InjectRepository(ExternalVaga)
    private readonly vagas: Repository<ExternalVaga>,
    @InjectRepository(ExternalVagaRegion)
    private readonly regions: Repository<ExternalVagaRegion>,
    private readonly dataSource: DataSource,
    private readonly auditLog: AdminAuditLogService,
  ) {}

  /** Fatia [offset, offset+take) das vagas externas visíveis, com os filtros da busca. */
  async searchVisible(
    dto: RadarQueryDto,
    offset: number,
    take: number,
  ): Promise<{ data: PublicExternalVaga[]; total: number }> {
    // Não sabemos salário, e vaga externa não tem fee nem aceita hunter.
    if (
      dto.allowHunters ||
      dto.feeMin !== undefined ||
      dto.salaryMin !== undefined
    ) {
      return { data: [], total: 0 };
    }
    const qb = this.vagas
      .createQueryBuilder('v')
      .innerJoin(
        ExternalVagaRegion,
        'r',
        'r.key = v.region AND r.enabled = true',
      )
      .where('v.hidden = false')
      .andWhere(`v.lastSeenAt > ${MAX_AGE_SQL}`)
      .andWhere('(v.deadline IS NULL OR v.deadline > NOW())');

    if (dto.q) {
      qb.andWhere('(LOWER(v.title) LIKE :q OR LOWER(v.companyName) LIKE :q)', {
        q: `%${dto.q.toLowerCase()}%`,
      });
    }
    if (dto.city) {
      qb.andWhere(`LOWER(v.city || ', ' || v.state) LIKE :city`, {
        city: `%${dto.city.toLowerCase()}%`,
      });
    }
    if (dto.segment)
      qb.andWhere('v.segment = :segment', { segment: dto.segment });
    if (dto.type) qb.andWhere('v.type = :type', { type: dto.type });
    if (dto.workMode)
      qb.andWhere('v.workMode = :workMode', { workMode: dto.workMode });

    const total = await qb.getCount();
    if (take <= 0 || offset >= total) return { data: [], total };
    const rows = await qb
      .orderBy('v.publishedAt', 'DESC')
      .addOrderBy('v.id', 'ASC')
      .skip(offset)
      .take(take)
      .getMany();
    return { data: rows.map((v) => this.toPublic(v)), total };
  }

  /** Quantas vagas externas o público vê agora. */
  async countVisible(): Promise<number> {
    return (await this.searchVisible({}, 0, 0)).total;
  }

  private toPublic(v: ExternalVaga): PublicExternalVaga {
    return {
      id: v.id,
      title: v.title,
      slug: null,
      description: '',
      location: v.city === v.state ? v.city : `${v.city}, ${v.state}`,
      type: v.type,
      workMode: v.workMode,
      segment: v.segment,
      publishedAt: v.publishedAt,
      allowHunters: false,
      external: { url: v.url, companyName: v.companyName, source: 'Gupy' },
    };
  }

  // ── Admin ────────────────────────────────────────────────────────────────

  async listRegions() {
    const saved = await this.regions.find();
    const counts = await this.vagas
      .createQueryBuilder('v')
      .select('v.region', 'region')
      .addSelect('COUNT(*)::int', 'count')
      .where('v.hidden = false')
      .andWhere(`v.lastSeenAt > ${MAX_AGE_SQL}`)
      .andWhere('(v.deadline IS NULL OR v.deadline > NOW())')
      .groupBy('v.region')
      .getRawMany<{ region: string; count: number }>();
    return REGIONS.map(({ key, label }) => {
      const row = saved.find((r) => r.key === key);
      return {
        key,
        label,
        enabled: row?.enabled ?? false,
        maxVagas: row?.maxVagas ?? 50,
        lastSyncedAt: row?.lastSyncedAt ?? null,
        count: counts.find((c) => c.region === key)?.count ?? 0,
      };
    });
  }

  async updateRegion(key: string, dto: UpdateRegionDto, adminId: string) {
    this.definition(key);
    const region = await this.getRegion(key);
    const before = { enabled: region.enabled, maxVagas: region.maxVagas };
    if (dto.enabled !== undefined) region.enabled = dto.enabled;
    if (dto.maxVagas !== undefined) region.maxVagas = dto.maxVagas;
    await this.regions.save(region);
    await this.auditLog.record({
      adminId,
      action: AdminAuditAction.EXTERNAL_VAGAS_REGION_UPDATE,
      targetType: 'ExternalVagaRegion',
      targetId: key,
      payloadBefore: before,
      payloadAfter: { enabled: region.enabled, maxVagas: region.maxVagas },
    });
    return { key, enabled: region.enabled, maxVagas: region.maxVagas };
  }

  async disableAll(adminId: string) {
    const result = await this.regions.update(
      { enabled: true },
      { enabled: false },
    );
    await this.auditLog.record({
      adminId,
      action: AdminAuditAction.EXTERNAL_VAGAS_DISABLE_ALL,
      targetType: 'ExternalVagaRegion',
      targetId: 'all',
    });
    return { disabled: result.affected ?? 0 };
  }

  async listAdmin(dto: ListExternalVagasDto) {
    const qb = this.vagas
      .createQueryBuilder('v')
      .orderBy('v.publishedAt', 'DESC')
      .addOrderBy('v.id', 'ASC');
    if (dto.region) qb.andWhere('v.region = :region', { region: dto.region });
    if (dto.q) {
      qb.andWhere('(LOWER(v.title) LIKE :q OR LOWER(v.companyName) LIKE :q)', {
        q: `%${dto.q.toLowerCase()}%`,
      });
    }
    return paginate(qb, dto.page, dto.limit);
  }

  async setHidden(id: string, hidden: boolean, adminId: string) {
    const vaga = await this.vagas.findOne({ where: { id } });
    if (!vaga) throw new NotFoundException('Vaga externa não encontrada');
    await this.vagas.update({ id }, { hidden });
    await this.auditLog.record({
      adminId,
      action: AdminAuditAction.EXTERNAL_VAGA_VISIBILITY,
      targetType: 'ExternalVaga',
      targetId: id,
      payloadBefore: { hidden: vaga.hidden, title: vaga.title },
      payloadAfter: { hidden },
    });
    return { id, hidden };
  }

  // ── Atualização ──────────────────────────────────────────────────────────

  @Cron(CronExpression.EVERY_DAY_AT_6AM)
  async syncEnabledRegions(): Promise<void> {
    const enabled = await this.regions.find({ where: { enabled: true } });
    for (const { key } of enabled) {
      try {
        await this.syncRegion(key);
      } catch (err) {
        this.logger.error(
          `Falha ao atualizar ${key}: ${(err as Error).message}`,
        );
      }
    }
  }

  /**
   * Troca a lista do lugar pelas vagas abertas agora na origem. Se a busca
   * falhar ou vier vazia, nada é apagado.
   */
  async syncRegion(key: string): Promise<{ key: string; imported: number }> {
    const definition = this.definition(key);
    if (this.syncing.has(key)) {
      throw new ConflictException('Este lugar já está sendo atualizado');
    }
    this.syncing.add(key);
    try {
      const { maxVagas } = await this.getRegion(key);
      const hidden = await this.vagas.find({
        where: { region: key, hidden: true },
        select: { id: true, externalId: true },
      });
      const jobs = await this.collect(
        definition,
        maxVagas,
        new Set(hidden.map((v) => v.externalId)),
      );
      if (!jobs.length) {
        throw new BadGatewayException(
          'A Gupy não devolveu vagas para este lugar',
        );
      }
      const now = new Date();
      await this.dataSource.transaction(async (manager) => {
        await manager.upsert(
          ExternalVaga,
          jobs.map((job) => ({
            ...job,
            source: GUPY_SOURCE,
            region: key,
            lastSeenAt: now,
          })),
          ['source', 'externalId'],
        );
        await manager.delete(ExternalVaga, {
          region: key,
          hidden: false,
          externalId: Not(In(jobs.map((j) => j.externalId))),
        });
        await manager.update(
          ExternalVagaRegion,
          { key },
          { lastSyncedAt: now },
        );
      });
      return { key, imported: jobs.length };
    } finally {
      this.syncing.delete(key);
    }
  }

  private async collect(
    region: RegionDefinition,
    max: number,
    excludedIds: ReadonlySet<string>,
  ): Promise<ExternalJob[]> {
    const lists: ExternalJob[][] = SEARCH_TERMS.map(() => []);
    const finished = new Set<number>();
    let picked: ExternalJob[] = [];
    let lastError: Error | null = null;

    for (
      let page = 1;
      page <= MAX_PAGES_PER_TERM && picked.length < max;
      page++
    ) {
      for (const [i, term] of SEARCH_TERMS.entries()) {
        if (finished.has(i)) continue;
        try {
          const jobs = await fetchGupyPage(region, term, page);
          if (!jobs.length) finished.add(i);
          lists[i].push(...jobs);
        } catch (err) {
          lastError = err as Error;
          finished.add(i);
        }
        await new Promise((r) => setTimeout(r, DELAY_BETWEEN_REQUESTS_MS));
      }
      picked = pickBalanced(lists, max, excludedIds, MAX_PER_COMPANY);
    }
    // Só passa do limite por empresa se não houver outras para completar.
    if (picked.length < max) picked = pickBalanced(lists, max, excludedIds);
    if (lastError) {
      this.logger.warn(
        `${region.key}: busca incompleta (${lastError.message})`,
      );
      if (!picked.length) {
        throw new BadGatewayException(
          'Não foi possível buscar as vagas na Gupy agora',
        );
      }
    }
    return picked;
  }

  private definition(key: string): RegionDefinition {
    const def = REGIONS.find((r) => r.key === key);
    if (!def) throw new NotFoundException('Lugar não encontrado');
    return def;
  }

  private async getRegion(key: string): Promise<ExternalVagaRegion> {
    await this.regions
      .createQueryBuilder()
      .insert()
      .values({ key })
      .orIgnore()
      .execute();
    return this.regions.findOneByOrFail({ key });
  }
}
