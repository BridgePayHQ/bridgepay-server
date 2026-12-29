import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantProfileService } from '../services/merchant-profile.service';
import {
  MerchantBranchDto,
  UpdateMerchantProfileDto,
} from '../dtos/merchant-profile.dto';

/** Settings → Business profile: what the organisation does, where, and its size. */
@ApiTags('Merchant Profile')
@Controller('merchant/profile')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantProfileController {
  constructor(private readonly profile: MerchantProfileService) {}

  @Get()
  @ApiOperation({
    summary:
      'The business profile, how complete it is, and the lists to choose from',
  })
  @ResponseMessage('Business profile retrieved')
  async get(@CurrentUser('id') staffId: string) {
    return this.profile.get(staffId);
  }

  @Patch()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Change the business profile (Super Admin or admin)',
  })
  @ResponseMessage('Business profile saved')
  async update(
    @CurrentUser('id') staffId: string,
    @Body() dto: UpdateMerchantProfileDto,
  ) {
    return this.profile.update(staffId, dto);
  }

  @Post('branches')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Add a branch (Super Admin or admin)' })
  @ResponseMessage('Branch added')
  async addBranch(
    @CurrentUser('id') staffId: string,
    @Body() dto: MerchantBranchDto,
  ) {
    return this.profile.addBranch(staffId, dto);
  }

  @Patch('branches/:id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Change a branch (Super Admin or admin)' })
  @ResponseMessage('Branch saved')
  async updateBranch(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
    @Body() dto: MerchantBranchDto,
  ) {
    return this.profile.updateBranch(staffId, id, dto);
  }

  @Delete('branches/:id')
  @ApiOperation({ summary: 'Remove a branch (Super Admin or admin)' })
  @ResponseMessage('Branch removed')
  async removeBranch(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ) {
    return this.profile.removeBranch(staffId, id);
  }
}
