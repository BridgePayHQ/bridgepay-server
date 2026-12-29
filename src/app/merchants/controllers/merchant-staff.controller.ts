import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantStaffService } from '../services/merchant-staff.service';
import { ChangeStaffRoleDto, InviteStaffDto } from '../dtos/staff.dto';

/**
 * The owner's team management. The team itself is listed on
 * GET /merchant/settings (`staff`).
 */
@ApiTags('Merchant Staff')
@Controller('merchant/staff')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantStaffController {
  constructor(private readonly staffService: MerchantStaffService) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Invite someone to the organisation (Super Admin only)' })
  @ResponseMessage('Invitation sent')
  async invite(
    @CurrentUser('id') staffId: string,
    @Body() dto: InviteStaffDto,
  ) {
    return this.staffService.invite(staffId, dto);
  }

  @Post(':id/resend-invite')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Send an invitation again (Super Admin only)' })
  @ResponseMessage('Invitation sent again')
  async resendInvite(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ) {
    return this.staffService.resendInvite(staffId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: "Change a staff member's role (Super Admin only)" })
  @ResponseMessage('Role changed')
  async changeRole(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
    @Body() dto: ChangeStaffRoleDto,
  ) {
    return this.staffService.changeRole(staffId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Remove someone from the organisation (Super Admin only)',
  })
  @ResponseMessage('Staff member removed')
  async remove(@CurrentUser('id') staffId: string, @Param('id') id: string) {
    return this.staffService.remove(staffId, id);
  }
}
