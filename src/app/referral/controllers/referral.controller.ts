import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { CurrentUser, HateoasLinks, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ReferralService } from '../services/referral.service';
import { GetEarningsQueryDto } from '../dtos/referral.dto';

@ApiTags('Referral')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('referral')
export class ReferralController {
  constructor(private readonly referralService: ReferralService) {}

  @Get('dashboard')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get referral dashboard stats and referral code' })
  @ResponseMessage('Referral dashboard retrieved successfully')
  @HateoasLinks((_, req) => ({
    earnings: {
      href: `${req.protocol}://${req.get('host')}/api/v1/referral/earnings`,
      method: 'GET',
      title: 'View commission earnings history',
    },
  }))
  async getDashboard(@CurrentUser('id') userId: string) {
    return this.referralService.getDashboard(userId);
  }

  @Get('earnings')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get paginated commission earnings history' })
  @ResponseMessage('Earnings retrieved successfully')
  @HateoasLinks((_, req) => ({
    self: {
      href: `${req.protocol}://${req.get('host')}/api/v1/referral/earnings`,
      method: 'GET',
    },
  }))
  async getEarnings(
    @CurrentUser('id') userId: string,
    @Query() query: GetEarningsQueryDto,
  ) {
    return this.referralService.getEarnings(userId, query.page, query.limit);
  }
}
