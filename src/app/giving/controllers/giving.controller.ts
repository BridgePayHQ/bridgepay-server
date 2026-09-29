import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { GivingService } from '../services/giving.service';
import { GiveDto, OrganisationsQueryDto } from '../dtos/giving.dto';

/** Consumer app: find an organisation and give to one of its purposes. */
@ApiTags('Giving')
@Controller('giving')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class GivingController {
  constructor(private readonly givingService: GivingService) {}

  @Get('organisations')
  @ApiOperation({ summary: 'Search approved organisations by name' })
  @ResponseMessage('Organisations retrieved')
  async searchOrganisations(@Query() query: OrganisationsQueryDto) {
    return this.givingService.searchOrganisations(query);
  }

  @Get('organisations/:id')
  @ApiOperation({ summary: 'An organisation and the purposes you can give to' })
  @ResponseMessage('Organisation retrieved')
  async getOrganisation(@Param('id') id: string) {
    return this.givingService.getOrganisation(id);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'X-Idempotency-Key',
    required: true,
    description: 'Unique per attempt; the same key never gives twice',
  })
  @ApiOperation({
    summary: 'Give to a purpose',
    description:
      'Debits your wallet, moves the money to the organisation and records the gift. ' +
      'Confirmed with your transaction PIN; no fee is charged to you.',
  })
  @ResponseMessage('Gift sent')
  async give(
    @CurrentUser('id') userId: string,
    @Body() dto: GiveDto,
    @Headers('x-idempotency-key') idempotencyKey?: string,
  ) {
    if (
      !idempotencyKey ||
      idempotencyKey.length < 8 ||
      idempotencyKey.length > 128
    ) {
      throw new CustomException(
        'X-Idempotency-Key header is required (8–128 characters)',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.IDEMPOTENCY_KEY_MISSING,
      );
    }
    return this.givingService.give(userId, dto, idempotencyKey);
  }
}
