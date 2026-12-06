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
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { Throttle } from '@nestjs/throttler';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { PurposesService } from '../services/purposes.service';
import { PurposeMovesService } from '../services/purpose-moves.service';
import { PurposeShareService } from '../services/purpose-share.service';
import {
  CreatePurposeDto,
  MonthQueryDto,
  MovePurposeMoneyDto,
  RenamePurposeDto,
  SetPurposeProgressDto,
} from '../dtos/purposes.dto';

@ApiTags('Merchant Purposes')
@Controller('merchant/purposes')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PurposesController {
  constructor(
    private readonly purposesService: PurposesService,
    private readonly movesService: PurposeMovesService,
    private readonly shareService: PurposeShareService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The organisation’s active purposes' })
  @ResponseMessage('Purposes retrieved')
  async list(@CurrentUser('id') staffId: string) {
    return this.purposesService.list(staffId);
  }

  @Get('insight')
  @ApiOperation({ summary: 'A month of giving, in total and per purpose' })
  @ResponseMessage('Insight retrieved')
  async getInsight(
    @CurrentUser('id') staffId: string,
    @Query() query: MonthQueryDto,
  ) {
    return this.purposesService.getInsight(staffId, query.month);
  }

  @Post('move')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Move money from one pocket to another (businesses only)',
  })
  @ResponseMessage('Money moved')
  async move(
    @CurrentUser('id') staffId: string,
    @Body() dto: MovePurposeMoneyDto,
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
    return this.movesService.move(staffId, dto, idempotencyKey);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a purpose' })
  @ResponseMessage('Purpose created')
  async create(
    @CurrentUser('id') staffId: string,
    @Body() dto: CreatePurposeDto,
  ) {
    return this.purposesService.create(staffId, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary: "One purpose's month: what it raised and the money that moved",
  })
  @ResponseMessage('Purpose retrieved')
  async getDetail(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
    @Query() query: MonthQueryDto,
  ) {
    return this.purposesService.getDetail(staffId, id, query.month);
  }

  @Post(':id/share-link')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'The link to a public page where anyone can pay into this purpose (made on first use)',
  })
  @ResponseMessage('Share link retrieved')
  async shareLink(@CurrentUser('id') staffId: string, @Param('id') id: string) {
    return this.shareService.link(staffId, id);
  }

  @Put(':id/progress')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Whether the public may see what this purpose has raised, with an optional target and end date',
  })
  @ResponseMessage('Progress settings saved')
  async setProgress(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
    @Body() dto: SetPurposeProgressDto,
  ) {
    return this.shareService.setProgress(staffId, id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename a purpose' })
  @ResponseMessage('Purpose renamed')
  async rename(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
    @Body() dto: RenamePurposeDto,
  ) {
    return this.purposesService.rename(staffId, id, dto.name);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete a purpose (not General; must hold no balance)',
  })
  @ResponseMessage('Purpose deleted')
  async remove(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ): Promise<null> {
    await this.purposesService.remove(staffId, id);
    return null;
  }
}
