import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@common/enums/roles.enum';
import { RolesGuard as CommonRolesGuard } from '@common/guards/roles.guard';
import { RolesGuard as AuthRolesGuard } from '@app/auth/guards/roles.guard';
import { AdminController } from './controllers/admin.controller';
import { AdminKYCController } from '../master/kyc/controllers/admin-kyc.controller';
import { AdminMerchantsController } from '../merchants/controllers/admin-merchants.controller';
import { AdminTierController } from '../master/kyc/controllers/admin-tier.controller';
import { AdminPayLinksController } from '../merchants/controllers/admin-pay-links.controller';
import { AdminPaymentRequestsController } from '../payment-requests/controllers/admin-payment-requests.controller';
import { AdminTransfersController } from '../transfers/controllers/admin-transfers.controller';

type Guard = { canActivate(ctx: ExecutionContext): boolean };

const contextFor = (cls: object, handler: string, role: UserRole) =>
  ({
    getHandler: () => (cls as { prototype: Record<string, unknown> }).prototype[handler],
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => ({ user: { roles: [role] } }) }),
  }) as unknown as ExecutionContext;

const allowed = (guard: Guard, cls: object, handler: string, role: UserRole) => {
  if (typeof (cls as { prototype: Record<string, unknown> }).prototype[handler] !== 'function') {
    throw new Error(`No route handler ${handler}`);
  }
  try {
    return guard.canActivate(contextFor(cls, handler, role));
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
};

const SUPPORT = UserRole.CUSTOMER_SERVICE;
const COMPLIANCE = UserRole.COMPLIANCE_LEAD;

describe('Staff access: Customer Support and Compliance Lead', () => {
  const common = new CommonRolesGuard(new Reflector());
  const auth = new AuthRolesGuard(new Reflector());

  describe('customers', () => {
    it.each(['getUsers', 'getUserDetails'])('both can find a customer (%s)', (h) => {
      expect(allowed(auth, AdminController, h, SUPPORT)).toBe(true);
      expect(allowed(auth, AdminController, h, COMPLIANCE)).toBe(true);
    });

    it('support can suspend and reactivate to solve a problem; compliance cannot', () => {
      for (const h of ['suspendUser', 'activateUser']) {
        expect(allowed(auth, AdminController, h, SUPPORT)).toBe(true);
        expect(allowed(auth, AdminController, h, COMPLIANCE)).toBe(false);
      }
    });

    it('neither can export every customer', () => {
      expect(allowed(auth, AdminController, 'exportUsers', SUPPORT)).toBe(false);
      expect(allowed(auth, AdminController, 'exportUsers', COMPLIANCE)).toBe(false);
      expect(allowed(auth, AdminController, 'exportUsers', UserRole.ADMIN)).toBe(true);
    });

    it('only compliance (and admins) can reveal a full BVN/NIN', () => {
      expect(allowed(auth, AdminController, 'revealIdentityNumber', COMPLIANCE)).toBe(true);
      expect(allowed(auth, AdminController, 'revealIdentityNumber', SUPPORT)).toBe(false);
    });
  });

  describe('KYC', () => {
    it.each(['getPending', 'getLogs'])('both can see KYC status (%s)', (h) => {
      expect(allowed(common, AdminKYCController, h, SUPPORT)).toBe(true);
      expect(allowed(common, AdminKYCController, h, COMPLIANCE)).toBe(true);
    });

    it.each(['review', 'batchReview'])('only compliance decides KYC (%s)', (h) => {
      expect(allowed(common, AdminKYCController, h, COMPLIANCE)).toBe(true);
      expect(allowed(common, AdminKYCController, h, UserRole.ADMIN)).toBe(true);
      expect(allowed(common, AdminKYCController, h, SUPPORT)).toBe(false);
      expect(allowed(common, AdminKYCController, h, UserRole.MARKETING_LEAD)).toBe(false);
    });
  });

  describe('KYB (organisations)', () => {
    it.each(['list', 'get'])('both can find an organisation (%s)', (h) => {
      expect(allowed(auth, AdminMerchantsController, h, SUPPORT)).toBe(true);
      expect(allowed(auth, AdminMerchantsController, h, COMPLIANCE)).toBe(true);
    });

    it.each(['documentsFor', 'documentFile', 'reviewDocument', 'approve'])(
      'only compliance reviews and approves (%s)',
      (h) => {
        expect(allowed(auth, AdminMerchantsController, h, COMPLIANCE)).toBe(true);
        expect(allowed(auth, AdminMerchantsController, h, SUPPORT)).toBe(false);
      },
    );

    it.each(['ledger', 'suspend', 'resolveWithdrawal'])('compliance has no money or suspend actions (%s)', (h) => {
      expect(allowed(auth, AdminMerchantsController, h, COMPLIANCE)).toBe(false);
    });
  });

  describe('support solving a business’s problem', () => {
    it('support can read an organisation’s transactions; compliance cannot', () => {
      expect(allowed(auth, AdminMerchantsController, 'transactions', SUPPORT)).toBe(true);
      expect(allowed(auth, AdminMerchantsController, 'transactions', COMPLIANCE)).toBe(false);
    });

    it.each(['ledger', 'suspend', 'resolveWithdrawal', 'repairLedger', 'sweepFees'])(
      'support moves no money and suspends no organisation (%s)',
      (h) => {
        expect(allowed(auth, AdminMerchantsController, h, SUPPORT)).toBe(false);
      },
    );
  });

  describe('support: read-only link payments, payment requests and held transfers', () => {
    const cases: [object, string, boolean][] = [
      [AdminPayLinksController, 'list', true],
      [AdminPayLinksController, 'retry', false],
      [AdminPayLinksController, 'settle', false],
      [AdminPaymentRequestsController, 'findAll', true],
      [AdminPaymentRequestsController, 'getMetrics', true],
      [AdminPaymentRequestsController, 'findOne', true],
      [AdminPaymentRequestsController, 'getAssistantById', true],
      [AdminPaymentRequestsController, 'assign', false],
      [AdminPaymentRequestsController, 'cancel', false],
      [AdminPaymentRequestsController, 'resolveDispute', false],
      [AdminPaymentRequestsController, 'suspendAssistant', false],
      [AdminTransfersController, 'listHeld', true],
      [AdminTransfersController, 'resolve', false],
      [AdminTransfersController, 'listFeeSweeps', false],
    ];
    it.each(cases)('%p.%s → support allowed: %s', (cls, h, expected) => {
      expect(allowed(auth, cls, h, SUPPORT)).toBe(expected);
      expect(allowed(auth, cls, h, COMPLIANCE)).toBe(false);
      expect(allowed(auth, cls, h, UserRole.ADMIN)).toBe(true);
    });
  });

  describe('KYC tier limits', () => {
    it('both can read the limits shown with a customer; neither can change them', () => {
      for (const role of [SUPPORT, COMPLIANCE]) {
        expect(allowed(common, AdminTierController, 'getAllTiers', role)).toBe(true);
        expect(allowed(common, AdminTierController, 'createTier', role)).toBe(false);
        expect(allowed(common, AdminTierController, 'updateTier', role)).toBe(false);
      }
    });
  });
});

describe('Organisation approval by compliance', () => {
  const build = (status: string) => {
    const service = {
      get: jest.fn().mockResolvedValue({ merchant: { status }, staff: [] }),
      approve: jest.fn().mockResolvedValue({ status: 'ACTIVE' }),
    };
    const controller = Object.create(AdminMerchantsController.prototype) as AdminMerchantsController;
    Object.assign(controller, { adminMerchantsService: service });
    const call = (roles: UserRole[]) => controller.approve({ id: 'staff1', roles }, 'org1', {});
    return { service, call };
  };

  it('lets compliance approve an organisation waiting for approval', async () => {
    const { service, call } = build('PENDING_APPROVAL');
    await call([COMPLIANCE]);
    expect(service.approve).toHaveBeenCalledWith('org1', 'staff1', {});
  });

  it('stops compliance reinstating a suspended organisation', async () => {
    const { service, call } = build('SUSPENDED');
    await expect(call([COMPLIANCE])).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.approve).not.toHaveBeenCalled();
  });

  it('lets an admin reinstate', async () => {
    const { service, call } = build('SUSPENDED');
    await call([UserRole.ADMIN]);
    expect(service.approve).toHaveBeenCalled();
    expect(service.get).not.toHaveBeenCalled();
  });
});

describe('BridgePay revenue is hidden from Customer Support', () => {
  const support = { roles: [UserRole.CUSTOMER_SERVICE] };
  const finance = { roles: [UserRole.FINANCE_ANALYST] };

  it('dashboard summary: no revenue or commissions', async () => {
    const controller = Object.create(AdminController.prototype) as AdminController;
    const summary = { all_users: 3, total_transactions: 9, total_transactions_volume: 100, total_revenue: 5, gross_revenue: 6, commissions_paid: 1 };
    Object.assign(controller, { adminService: { getDashboardSummary: jest.fn().mockResolvedValue(summary) } });

    await expect(controller.getDashboardSummary(support)).resolves.toEqual({
      ...summary, total_revenue: null, gross_revenue: null, commissions_paid: null,
    });
    await expect(controller.getDashboardSummary(finance)).resolves.toEqual(summary);
  });

  it('transaction history: no revenue total, no bill commission', async () => {
    const controller = Object.create(AdminController.prototype) as AdminController;
    const bill = { _id: 't1', amount: 10_000, meta: { bill_type: 'airtime', recipient_name: 'MTN', bill_bridgepay_share_kobo: 150, provider_commission_kobo: 300, provider_debited_kobo: 9_700 } };
    const result = { transactions: [bill], metrics: { totalVolumeProcessed: 100, totalTransactions: 1, successfulTransactions: 1, balance: 0, revenueGenerated: 1.5 }, meta: {} };
    Object.assign(controller, {
      adminService: {
        getPlatformTransactions: jest.fn().mockResolvedValue(result),
        getTransactionById: jest.fn().mockResolvedValue(bill),
      },
    });

    const seen = await controller.getPlatformTransactions({} as never, support);
    expect(seen.metrics.revenueGenerated).toBeNull();
    expect(seen.transactions[0].meta).toEqual({ bill_type: 'airtime', recipient_name: 'MTN' });
    expect((await controller.getTransactionDetails('t1', support)).meta).toEqual({ bill_type: 'airtime', recipient_name: 'MTN' });
    expect(await controller.getPlatformTransactions({} as never, finance)).toEqual(result);
  });

  it('business transactions: no revenue per row or in total', async () => {
    const controller = Object.create(AdminMerchantsController.prototype) as AdminMerchantsController;
    const result = { transactions: [{ id: 'w1', amount_kobo: 1_000, revenue_kobo: 20 }], metrics: { revenueGenerated: 0.2 }, meta: {} };
    Object.assign(controller, { adminMerchantsService: { platformTransactions: jest.fn().mockResolvedValue(result) } });

    const seen = await controller.platformTransactions({} as never, support);
    expect(seen.transactions[0]).toEqual({ id: 'w1', amount_kobo: 1_000, revenue_kobo: null });
    expect(seen.metrics.revenueGenerated).toBeNull();
    expect(await controller.platformTransactions({} as never, finance)).toEqual(result);
  });

  it('payment requests: no commission or net revenue', async () => {
    const controller = Object.create(AdminPaymentRequestsController.prototype) as AdminPaymentRequestsController;
    const pr = { _id: 'r1', service_fee_ngn: 4_155, commission_kobo: 103_875, customer: { name: 'Ada Obi' } };
    Object.assign(controller, {
      paymentRequestsService: {
        adminFindOne: jest.fn().mockResolvedValue(pr),
        adminFindAll: jest.fn().mockResolvedValue({ docs: [pr], totalDocs: 1 }),
        getPaymentRequestMetrics: jest.fn().mockResolvedValue({ totalVolumeNgn: 19_639, totalRevenueNgn: 3_116 }),
      },
    });

    expect(await controller.findOne('r1', support)).toEqual({ ...pr, commission_kobo: null });
    expect((await controller.findAll({} as never, support)).docs[0].commission_kobo).toBeNull();
    expect(await controller.getMetrics(support)).toEqual({ totalVolumeNgn: 19_639, totalRevenueNgn: null });
    expect(await controller.findOne('r1', finance)).toEqual(pr);
  });

  it('link payments: no fees earned, no BridgePay part per payment', async () => {
    const controller = Object.create(AdminPayLinksController.prototype) as AdminPayLinksController;
    const result = { earned_kobo: 900, earned_count: 3, held_kobo: 0, payments: [{ id: 'p1', amount_kobo: 5_000, bridgepay_kobo: 60, revenue_status: 'completed', revenue_reference: 'BPL-REV-1' }] };
    Object.assign(controller, { payments: { adminList: jest.fn().mockResolvedValue(result) } });

    const seen = await controller.list(support);
    expect(seen).toMatchObject({ earned_kobo: null, earned_count: null, held_kobo: 0 });
    expect(seen.payments[0]).toMatchObject({ id: 'p1', amount_kobo: 5_000, bridgepay_kobo: null, revenue_status: null, revenue_reference: null });
    expect(await controller.list({ roles: [UserRole.ADMIN] })).toEqual(result);
  });
});
