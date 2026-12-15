import {
  Controller,
  Get,
  Patch,
  Post,
  Body,
  Param,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { TierService } from '../services/tier.service';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '@common/guards/roles.guard';
import { Roles, CurrentUser, ResponseMessage } from '@common/decorators';
import { STAFF_ROLES, UserRole } from '@common/enums/roles.enum';
import { Tier, TierLevel } from '../schemas/tier.schema';

@ApiTags('Admin / KYC Tiers')
@ApiBearerAuth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('admin/kyc/tiers')
export class AdminTierController {
  constructor(private readonly tierService: TierService) {}

  @Get()
  // Every staff role may read the limits (shown with a customer's tier);
  // only admins change them.
  @Roles(...STAFF_ROLES)
  @ApiOperation({ summary: 'List all tiers (Admin)' })
  @ResponseMessage('Tiers retrieved successfully')
  async getAllTiers() {
    return this.tierService.getAllTiers();
  }

  @Post()
  @ApiOperation({ summary: 'Create a new tier (Admin)' })
  @ResponseMessage('Tier created successfully')
  async createTier(@Body() body: Partial<Tier>) {
    return this.tierService.createTier(body);
  }

  @Patch(':level')
  @ApiOperation({ summary: 'Update a tier (Admin)' })
  @ResponseMessage('Tier updated successfully')
  async updateTier(
    @Param('level', ParseIntPipe) level: TierLevel,
    @Body() body: Partial<Tier>,
    @CurrentUser('id') adminId: string,
  ) {
    return this.tierService.updateTier(level, body, adminId);
  }
}
