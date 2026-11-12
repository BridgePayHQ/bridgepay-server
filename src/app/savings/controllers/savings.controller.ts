import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { CurrentUser, HateoasLinks, ResponseMessage } from '@common/decorators';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { SavingsPlansService } from '../services/savings-plans.service';
import {
  BreakSavingsPlanDto,
  CreateSavingsPlanDto,
  DeleteSavingsPlanDto,
  ListSavingsPlansDto,
  PageDto,
  SavingsAmountDto,
  UpdateSavingsPlanDto,
} from '../dtos/savings.dto';

const IDEMPOTENCY_HEADER = {
  name: 'X-Idempotency-Key',
  required: true,
  description: 'Unique per attempt (8–128 chars); a retry with the same key never moves money twice',
};

function requireKey(key?: string): string {
  if (!key || key.length < 8 || key.length > 128) {
    throw new CustomException(
      'X-Idempotency-Key header is required (8–128 characters)',
      HttpStatus.BAD_REQUEST,
      ErrorCodes.IDEMPOTENCY_KEY_MISSING,
    );
  }
  return key;
}

const base = (req: { protocol: string; get(h: string): string | undefined }) =>
  `${req.protocol}://${req.get('host')}/api/v1/savings`;

/**
 * Savings ("Save" / goals). Plan §4.4. Every action that creates a goal,
 * moves money or deletes one needs the transaction PIN (D7).
 */
@ApiTags('Savings')
@Controller('savings')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class SavingsController {
  constructor(private readonly plans: SavingsPlansService) {}

  @Get('config')
  @ApiOperation({
    summary: 'Savings rules for this user',
    description: 'Lock lengths, penalty, minimums, limits, terms; and whether savings is enabled for you.',
  })
  @ResponseMessage('Savings config retrieved')
  config(@CurrentUser('id') userId: string) {
    return this.plans.config(userId);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Available balance and totals saved' })
  @ResponseMessage('Savings summary retrieved')
  @HateoasLinks((_d, req) => ({
    plans: { href: `${base(req)}/plans`, method: 'GET', title: 'Savings goals' },
  }))
  summary(@CurrentUser('id') userId: string) {
    return this.plans.summary(userId);
  }

  @Get('plans')
  @ApiOperation({ summary: 'Your goals (default: open ones)' })
  @ResponseMessage('Savings goals retrieved')
  list(@CurrentUser('id') userId: string, @Query() query: ListSavingsPlansDto) {
    return this.plans.list(userId, query);
  }

  @Post('plans')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({
    summary: 'Create a goal',
    description: 'Flexible or Locked, with an optional first deposit and auto-save. PIN required.',
  })
  @ResponseMessage('Savings goal created')
  @HateoasLinks((d: { id?: string }, req) => ({
    self: { href: `${base(req)}/plans/${d?.id}`, method: 'GET', title: 'This goal' },
    deposit: { href: `${base(req)}/plans/${d?.id}/deposits`, method: 'POST', title: 'Add money' },
  }))
  create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateSavingsPlanDto,
    @Headers('x-idempotency-key') key?: string,
  ) {
    return this.plans.create(userId, dto, requireKey(key));
  }

  @Get('plans/:id')
  @ApiOperation({ summary: 'A goal, with progress, days left and next auto-save' })
  @ResponseMessage('Savings goal retrieved')
  @HateoasLinks((d: { id?: string }, req) => ({
    moves: { href: `${base(req)}/plans/${d?.id}/moves`, method: 'GET', title: 'History' },
    deposit: { href: `${base(req)}/plans/${d?.id}/deposits`, method: 'POST', title: 'Add money' },
    withdraw: { href: `${base(req)}/plans/${d?.id}/withdrawals`, method: 'POST', title: 'Withdraw' },
    'break-quote': { href: `${base(req)}/plans/${d?.id}/break-quote`, method: 'GET', title: 'Break early (quote)' },
  }))
  get(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.plans.get(userId, id);
  }

  @Patch('plans/:id')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Rename, retarget, restyle, or change auto-save',
    description: 'Turning auto-save on or changing it needs `pin`; turning it off does not.',
  })
  @ResponseMessage('Savings goal updated')
  update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateSavingsPlanDto,
  ) {
    return this.plans.update(userId, id, dto);
  }

  @Delete('plans/:id')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Delete (close) a goal',
    description:
      'Only when empty, or with withdraw_remaining for a Flexible or matured goal. A Locked goal with money before maturity returns SAVINGS_LOCKED. PIN required.',
  })
  @ResponseMessage('Savings goal closed')
  close(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: DeleteSavingsPlanDto,
  ) {
    return this.plans.close(userId, id, dto);
  }

  @Post('plans/:id/deposits')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Move money from your wallet into a goal (PIN)' })
  @ResponseMessage('Money saved')
  deposit(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: SavingsAmountDto,
    @Headers('x-idempotency-key') key?: string,
  ) {
    return this.plans.deposit(userId, id, dto, requireKey(key));
  }

  @Post('plans/:id/withdrawals')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Move money from a Flexible or matured goal to your wallet (PIN)' })
  @ResponseMessage('Money withdrawn')
  withdraw(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: SavingsAmountDto,
    @Headers('x-idempotency-key') key?: string,
  ) {
    return this.plans.withdraw(userId, id, dto, requireKey(key));
  }

  @Get('plans/:id/break-quote')
  @ApiOperation({ summary: 'What breaking a Locked goal early costs now (valid 5 minutes)' })
  @ResponseMessage('Break quote retrieved')
  breakQuote(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return this.plans.breakQuote(userId, id);
  }

  @Post('plans/:id/break')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOperation({ summary: 'Break a Locked goal early, with a quote (PIN)' })
  @ResponseMessage('Savings goal broken')
  breakPlan(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: BreakSavingsPlanDto,
    @Headers('x-idempotency-key') key?: string,
  ) {
    return this.plans.breakPlan(userId, id, dto, requireKey(key));
  }

  @Get('plans/:id/moves')
  @ApiOperation({ summary: 'A goal’s money history' })
  @ResponseMessage('Savings history retrieved')
  moves(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Query() query: PageDto,
  ) {
    return this.plans.listMoves(userId, id, query);
  }
}
