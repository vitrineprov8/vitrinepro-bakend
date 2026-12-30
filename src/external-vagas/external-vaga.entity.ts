import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { VagaSegment, VagaType, VagaWorkMode } from '../vagas/vaga.entity';

/**
 * Vaga de outro site. Fica fora da tabela `vagas` de propósito: não tem dono,
 * candidatura, hunter nem fee. Guardamos só o necessário para o card e o link;
 * a descrição continua no site de origem.
 */
@Entity('external_vagas')
@Unique('UQ_external_vagas_source_externalId', ['source', 'externalId'])
@Index('IDX_external_vagas_region_publishedAt', ['region', 'publishedAt'])
export class ExternalVaga {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 20 })
  source: string;

  @Column({ type: 'varchar', length: 64 })
  externalId: string;

  @Column({ type: 'varchar', length: 40 })
  region: string;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'varchar', length: 255 })
  companyName: string;

  @Column({ type: 'varchar', length: 120 })
  city: string;

  @Column({ type: 'varchar', length: 60 })
  state: string;

  @Column({ type: 'varchar', length: 40 })
  segment: VagaSegment;

  @Column({ type: 'varchar', length: 20, nullable: true })
  type: VagaType | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  workMode: VagaWorkMode | null;

  @Column({ type: 'text' })
  url: string;

  @Column({ type: 'timestamptz' })
  publishedAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  deadline: Date | null;

  /** Ocultada pelo admin: não aparece e não volta na próxima atualização. */
  @Column({ type: 'boolean', default: false })
  hidden: boolean;

  /** Última vez que o site de origem ainda listava a vaga. */
  @Column({ type: 'timestamptz' })
  lastSeenAt: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
