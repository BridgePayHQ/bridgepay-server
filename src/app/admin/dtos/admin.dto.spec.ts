import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UserRole } from '@common/enums/roles.enum';
import { ColdInviteAdminDto, InviteAdminDto } from './admin.dto';

const invite = (role: UserRole) =>
  validateSync(
    plainToInstance(InviteAdminDto, {
      firstname: 'Ada',
      lastname: 'Obi',
      email: 'ada@example.com',
      role,
    }),
  );

describe('Admin invites', () => {
  it.each([
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.ACCOUNT_OFFICER,
    UserRole.MARKETING_LEAD,
    UserRole.FINANCE_ANALYST,
  ])('accepts the staff role %s', (role) => {
    expect(invite(role)).toHaveLength(0);
  });

  it.each([UserRole.SUPER_ADMIN, UserRole.USER, UserRole.MERCHANT, UserRole.PAYMENT_ASSISTANT])(
    'refuses %s',
    (role) => {
      expect(invite(role).map((e) => e.property)).toEqual(['role']);
    },
  );

  it('lets the first, secret-protected invite create a Super Admin', () => {
    const errors = validateSync(
      plainToInstance(ColdInviteAdminDto, {
        firstname: 'Ada',
        lastname: 'Obi',
        email: 'ada@example.com',
        role: UserRole.SUPER_ADMIN,
        secret: 's',
      }),
    );
    expect(errors).toHaveLength(0);
  });
});
