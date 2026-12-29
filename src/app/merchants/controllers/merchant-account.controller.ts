import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantAccountClosureService } from '../services/merchant-account-closure.service';
import { DeleteMerchantAccountDto } from '../dtos/account-closure.dto';

/** Settings → Delete account. */
@ApiTags('Merchant Settings')
@Controller('merchant/account')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantAccountController {
  constructor(private readonly closure: MerchantAccountClosureService) {}

  @Get('deletion')
  @ApiOperation({
    summary:
      'What deleting this account means for the signed-in staff member, and what blocks it',
  })
  @ResponseMessage('Account deletion status')
  async status(@CurrentUser('id') staffId: string) {
    return this.closure.status(staffId);
  }

  @Post('delete')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Delete my account (staff) or ask BridgePay to close the organisation (Super Admin)',
  })
  @ResponseMessage('Account deletion started')
  async delete(
    @CurrentUser('id') staffId: string,
    @Body() dto: DeleteMerchantAccountDto,
  ) {
    return this.closure.deleteMyAccount(staffId, dto.password, dto.reason);
  }

  @Delete('closure')
  @ApiOperation({ summary: 'Cancel the closure request (Super Admin)' })
  @ResponseMessage('Closure request cancelled')
  async cancel(@CurrentUser('id') staffId: string) {
    return this.closure.cancelClosure(staffId);
  }
}
