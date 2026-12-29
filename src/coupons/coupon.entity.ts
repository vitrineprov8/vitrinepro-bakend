import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User, PlanTier } from '../users/user.entity';

export enum DiscountType {
  PERCENT = 'PERCENT',
  FIXED = 'FIXED',
}

@Entity('coupons')
export class Coupon {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Unique coupon code — indexed for fast lookup by code */
  @Index()
  @Column({ type: 'varchar', length: 32, unique: true })
  code: string;

  /** Owner of the coupon (the user whose referral link generated it).
   *  Null for admin-created promotional coupons. */
  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'ownerId' })
  owner: User | null;

  @Column({ type: 'uuid', nullable: true })
  ownerId: string | null;

  @Column({ type: 'enum', enum: DiscountType })
  discountType: DiscountType;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  discountValue: number;

  @Column({ type: 'boolean', default: true })
  isActive: boolean;

  // A5 — Cupons de campanha (painel admin): validade + limite de usos.
  // Cupons de referral (ownerId != null) simplesmente deixam esses campos
  // null (sem restrição de data/limite), mesmo comportamento de antes.
  @Column({ type: 'timestamp', nullable: true })
  validFrom: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  validUntil: Date | null;

  @Column({ type: 'int', nullable: true })
  usageLimit: number | null;

  @Column({ type: 'int', default: 0 })
  usageCount: number;

  /** Único plano em que o cupom vale. Null = todos os planos pagos. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  plan: PlanTier | null;

  /** Dias de acesso concedidos por um cupom que zera o total. Null = 30. */
  @Column({ type: 'int', nullable: true })
  durationDays: number | null;

  @CreateDateColumn()
  createdAt: Date;
}
