import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** Lugar de onde trazemos vagas externas. Nasce desligado; o admin liga. */
@Entity('external_vaga_regions')
export class ExternalVagaRegion {
  @PrimaryColumn({ type: 'varchar', length: 40 })
  key: string;

  @Column({ type: 'boolean', default: false })
  enabled: boolean;

  @Column({ type: 'integer', default: 50 })
  maxVagas: number;

  @Column({ type: 'timestamptz', nullable: true })
  lastSyncedAt: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
