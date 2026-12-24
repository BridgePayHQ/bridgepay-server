import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@common/guards/roles.guard';
import {
  CurrentUser,
  Public,
  ResponseMessage,
  Roles,
} from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { PricingService } from './pricing.service';
import { ProposePricingDto, RejectPricingDto } from './pricing.dto';
import type { PricingActor } from './schemas/pricing-version.schema';

interface RequestUser {
  id: string;
  email?: string;
  roles?: string[];
}

const actorOf = (user: RequestUser): PricingActor => ({
  id: String(user.id),
  email: user.email ?? null,
});

/**
 * The fee schedule on the admin dashboard (Pricing page). A change is
 * proposed by an Admin or Super Admin and approved by a different Super
 * Admin; nobody can change prices alone.
 */
@ApiTags('Admin Pricing')
@Controller('admin/pricing')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class AdminPricingController {
  constructor(private readonly pricing: PricingService) {}

  @Get()
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiOperation({
    summary:
      'The fees in force, any change waiting or scheduled, and the history',
  })
  @ResponseMessage('Pricing retrieved')
  overview() {
    return this.pricing.overview();
  }

  @Post()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({
    summary: 'Propose a new fee schedule (needs a second admin to approve)',
  })
  @ResponseMessage('Change proposed')
  propose(@CurrentUser() user: RequestUser, @Body() dto: ProposePricingDto) {
    return this.pricing.propose(actorOf(user), dto);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Approve a proposed change (not your own)' })
  @ResponseMessage('Change approved')
  approve(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.pricing.approve(actorOf(user), id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Reject a proposed change, saying why' })
  @ResponseMessage('Change rejected')
  reject(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: RejectPricingDto,
  ) {
    return this.pricing.reject(actorOf(user), id, dto.reason);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Withdraw a change before it takes effect' })
  @ResponseMessage('Change withdrawn')
  cancel(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    return this.pricing.cancel(
      {
        ...actorOf(user),
        isSuperAdmin: (user.roles ?? []).includes(UserRole.SUPER_ADMIN),
      },
      id,
    );
  }
}

/**
 * The fees in force, for the apps' "Fees" information screens. Never used to
 * charge: every amount a customer confirms comes from a server quote.
 */
@ApiTags('Pricing')
@Controller('pricing')
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'BridgePay’s fees in force (for display only)' })
  @ResponseMessage('Pricing retrieved')
  current() {
    const { version, schedule } = this.pricing.current();
    return { version, ...schedule };
  }
}
