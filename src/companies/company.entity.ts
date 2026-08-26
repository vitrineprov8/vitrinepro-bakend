import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  ManyToMany,
  JoinTable,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../users/user.entity';
import { Team } from '../teams/team.entity';

@Entity('companies')
export class Company {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  name: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  logoUrl: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  industry: string | null;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** T-T05 — site do cliente, exibido no modal "Novo cliente" / página do cliente. */
  @Column({ type: 'varchar', length: 500, nullable: true })
  website: string | null;

  /**
   * The recruiter who owns/manages this client company.
   * Cascades on user deletion so no orphan rows remain.
   */
  @Index()
  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'ownerId' })
  owner: User;

  @Column({ type: 'uuid' })
  ownerId: string;

  /**
   * Multi-time — o time (consultoria/equipe) dono da carteira à qual este
   * cliente pertence. Escopo de listagem/visibilidade em contexto de time é
   * SEMPRE por `teamId` (não por `ownerId`, que vazaria clientes entre os
   * vários times de um mesmo dono ENTERPRISE). Null = cliente legado criado
   * fora de contexto de time (visível só no contexto pessoal do owner).
   * ON DELETE SET NULL: excluir um time não apaga a carteira.
   */
  @Index()
  @ManyToOne(() => Team, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'teamId' })
  team: Team | null;

  @Column({ type: 'uuid', nullable: true })
  teamId: string | null;

  /**
   * Recruiters from the owner's team assigned to manage this client.
   * Each must be an ACTIVE team member of the owner.
   */
  @ManyToMany(() => User)
  @JoinTable({
    name: 'company_recruiters',
    joinColumn: { name: 'companyId', referencedColumnName: 'id' },
    inverseJoinColumn: { name: 'userId', referencedColumnName: 'id' },
  })
  assignedRecruiters: User[];

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
