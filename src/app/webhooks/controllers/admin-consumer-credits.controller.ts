import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CurrentUser, ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { ConsumerCreditsService } from '../services/consumer-credits.service';
import { ConsumerCreditStatus } from '../schemas/consumer-pending-credit.schema';

export class ConsumerCreditsQueryDto {
  @IsOptional()
  @IsEnum(ConsumerCreditStatus)
  status?: ConsumerCreditStatus;

  @IsOptional()
  @IsMongoId()
  user_id?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

/** Incoming user credits held until SafeHaven's statement confirms them (P0.6). */
@ApiTags('Admin Consumer Credits')
@Controller('admin/consumer-credits')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
@ApiBearerAuth()
export class AdminConsumerCreditsController {
  constructor(private readonly credits: ConsumerCreditsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Credit webhooks held for statement confirmation (filter by status / user)',
  })
  @ResponseMessage('Held credits retrieved')
  list(@Query() query: ConsumerCreditsQueryDto) {
    return this.credits.list(query);
  }

  @Post(':id/recheck')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Look for a pending or unconfirmed credit on the SafeHaven statement now; credits the wallet if found',
  })
  @ResponseMessage('Credit rechecked')
  recheck(@CurrentUser('id') adminId: string, @Param('id') id: string) {
    return this.credits.recheck(id, adminId);
  }
}
