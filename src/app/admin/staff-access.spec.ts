import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@common/enums/roles.enum';
import { RolesGuard as CommonRolesGuard } from '@common/guards/roles.guard';
import { RolesGuard as AuthRolesGuard } from '@app/auth/guards/roles.guard';
import { AdminController } from './controllers/admin.controller';
import { AdminKYCController } from '../master/kyc/controllers/admin-kyc.controller';
import { AdminMerchantsController } from '../merchants/controllers/admin-merchants.controller';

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
