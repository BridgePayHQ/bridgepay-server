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
import {
  BillQuoteQueryDto,
  BillTypeQueryDto,
  PayBillDto,
  VerifyBillDto,
} from '../dtos/bills.dto';
import { BillsService } from '../services/bills.service';

/** Electricity, airtime, data and cable TV, paid from the wallet. */
@ApiTags('Bills')
@Controller('bills')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class BillsController {
  constructor(private readonly billsService: BillsService) {}

  @Get('categories')
  @ApiOperation({ summary: 'Providers for a kind of bill' })
  @ResponseMessage('Providers retrieved')
  categories(@Query() query: BillTypeQueryDto) {
    return this.billsService.categories(query.type);
  }

  @Get('quote')
  @ApiOperation({
    summary: 'Fee, cashback and BridgePay share for a bill, before paying',
    description:
      'For the confirm screen. An estimate from SafeHaven\'s published commission; the final split uses what SafeHaven actually debits. All zero while the commission split is off.',
  })
  @ResponseMessage('Quote retrieved')
  quote(@Query() query: BillQuoteQueryDto) {
    return this.billsService.quote(query.type, query.category_id, query.amount_kobo);
  }

  @Get('categories/:id/products')
  @ApiOperation({ summary: 'Data and cable TV plans for a provider' })
  @ResponseMessage('Plans retrieved')
  products(@Param('id') id: string, @Query() query: BillTypeQueryDto) {
    return this.billsService.products(query.type, id);
  }

  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Check a meter or smart card number' })
  @ResponseMessage('Customer verified')
  verify(@Body() dto: VerifyBillDto) {
    return this.billsService.verify(dto);
  }

  @Post('pay')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'X-Idempotency-Key',
    required: true,
    description: 'Unique per payment; the same key never pays twice',
  })
  @ApiOperation({ summary: 'Pay a bill, confirmed with the transaction PIN' })
  @ResponseMessage('Payment received')
  pay(
    @CurrentUser('id') userId: string,
    @Body() dto: PayBillDto,
    @Headers('x-idempotency-key') idempotencyKey?: string,
  ) {
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw new CustomException(
        'X-Idempotency-Key header is required (8–128 characters)',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.IDEMPOTENCY_KEY_MISSING,
      );
    }
    return this.billsService.pay(userId, dto, idempotencyKey);
  }

  @Get('payments/:reference')
  @ApiOperation({ summary: 'The current status of one of your bill payments' })
  @ResponseMessage('Payment retrieved')
  payment(@CurrentUser('id') userId: string, @Param('reference') reference: string) {
    return this.billsService.getPayment(userId, reference);
  }
}
