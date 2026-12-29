import { CouponsService } from './coupons.service';
import { Coupon, DiscountType } from './coupon.entity';
import { PlanTier } from '../users/user.entity';

const baseCoupon = (over: Partial<Coupon> = {}): Coupon =>
  ({
    id: 'c1', code: 'FUNDADOR', ownerId: null, isActive: true,
    discountType: DiscountType.PERCENT, discountValue: 100,
    validFrom: null, validUntil: null, usageLimit: 10, usageCount: 0,
    plan: PlanTier.RECRUITER, durationDays: null, ...over,
  }) as Coupon;

function setup(coupon: Coupon | null, used = false) {
  const coupons = {
    findOne: jest.fn().mockResolvedValue(coupon),
    create: jest.fn((c) => c),
    save: jest.fn(async (c) => c),
  };
  const redemptions = { exists: jest.fn().mockResolvedValue(used), insert: jest.fn() };
  const manager = {
    findOne: jest.fn().mockResolvedValue(coupon),
    getRepository: () => redemptions,
    increment: jest.fn(),
  };
  const service = new CouponsService(
    coupons as any, redemptions as any, {} as any, { record: jest.fn() } as any,
  );
  return { service, coupons, redemptions, manager };
}

describe('CouponsService', () => {
  describe('validate', () => {
    it('aceita no plano certo e normaliza o código', async () => {
      const { service, coupons } = setup(baseCoupon());
      expect((await service.validate(' fundador ', 'u1', PlanTier.RECRUITER)).valid).toBe(true);
      expect(coupons.findOne).toHaveBeenCalledWith({ where: { code: 'FUNDADOR' } });
    });

    it.each([
      ['outro plano', {}, false, PlanTier.ENTERPRISE, 'WRONG_PLAN'],
      ['já usado pela conta', {}, true, PlanTier.RECRUITER, 'ALREADY_USED'],
      ['esgotado', { usageCount: 10 }, false, PlanTier.RECRUITER, 'INVALID'],
      ['expirado', { validUntil: new Date(0) }, false, PlanTier.RECRUITER, 'INVALID'],
      ['inativo', { isActive: false }, false, PlanTier.RECRUITER, 'INVALID'],
      ['próprio cupom', { ownerId: 'u1' }, false, PlanTier.RECRUITER, 'INVALID'],
    ])('recusa: %s', async (_n, over, used, plan, reason) => {
      const { service } = setup(baseCoupon(over as Partial<Coupon>), used as boolean);
      expect(await service.validate('FUNDADOR', 'u1', plan as PlanTier)).toEqual({ valid: false, reason });
    });
  });

  describe('redeem', () => {
    it('trava o cupom, registra e conta o uso', async () => {
      const { service, manager, redemptions } = setup(baseCoupon());
      await service.redeem(manager as any, 'FUNDADOR', 'u1', PlanTier.RECRUITER, 's1');
      expect(manager.findOne.mock.calls[0][1].lock).toEqual({ mode: 'pessimistic_write' });
      expect(redemptions.insert).toHaveBeenCalledTimes(1);
      expect(manager.increment).toHaveBeenCalledWith(Coupon, { id: 'c1' }, 'usageCount', 1);
    });

    it('recusa reuso sem registrar nada', async () => {
      const { service, manager, redemptions } = setup(baseCoupon(), true);
      await expect(
        service.redeem(manager as any, 'FUNDADOR', 'u1', PlanTier.RECRUITER, 's1'),
      ).rejects.toThrow('já utilizou');
      expect(redemptions.insert).not.toHaveBeenCalled();
      expect(manager.increment).not.toHaveBeenCalled();
    });
  });

  describe('createCampaign', () => {
    const dto = { code: 'X', discountType: DiscountType.PERCENT, discountValue: 100, usageLimit: 5, plan: PlanTier.RECRUITER };

    it.each([
      ['grátis sem plano', { plan: null }, 'plano definido'],
      ['grátis sem limite', { usageLimit: null }, 'limite de usos'],
      ['acima de 100%', { discountValue: 150 }, '100%'],
      ['fixo que cobre o plano sem limite', { discountType: DiscountType.FIXED, discountValue: 50, usageLimit: null }, 'limite de usos'],
      ['duração em cupom pago', { discountValue: 20, durationDays: 90 }, 'duração'],
    ])('recusa: %s', async (_n, over, msg) => {
      const { service, coupons } = setup(null);
      await expect(service.createCampaign({ ...dto, ...over } as any, 'a1')).rejects.toThrow(msg);
      expect(coupons.save).not.toHaveBeenCalled();
    });

    it('cria cupom grátis com plano, limite e duração', async () => {
      const { service } = setup(null);
      expect(await service.createCampaign({ ...dto, durationDays: 90 }, 'a1')).toMatchObject({
        plan: PlanTier.RECRUITER, usageLimit: 5, durationDays: 90,
      });
    });
  });
});
