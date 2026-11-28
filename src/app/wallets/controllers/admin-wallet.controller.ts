import { Controller, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HateoasLinks, ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { WalletLedgerService } from '../services/wallet-ledger.service';

@ApiTags('Admin Wallets')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class AdminWalletController {
  constructor(private readonly ledger: WalletLedgerService) {}

  @Post('users/:id/wallet/sync')
  @ApiOperation({
    summary: 'Force a SafeHaven sync of a user’s wallet and return its components',
    description:
      'Reads the SafeHaven sub-account balance now (master) and returns master, saved, held, owed and available, plus the active holds.',
  })
  // Customer Support too: it only reads SafeHaven and refreshes our copy of
  // the balance (no money moves), the usual fix for "my balance is wrong".
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ResponseMessage('Wallet synced with SafeHaven')
  @HateoasLinks<{ user_id: string }>((data, req) => ({
    savings: {
      href: `${req.protocol}://${req.get('host')}/api/v1/admin/users/${data?.user_id}/savings`,
      method: 'GET',
      title: 'Savings and balance components',
    },
  }))
  async sync(@Param('id') userId: string) {
    const result = await this.ledger.forceSync(userId);
    if (!result) throw new NotFoundException('Wallet not found');
    return result;
  }
}
