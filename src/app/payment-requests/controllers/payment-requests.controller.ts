import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
  Request as NestRequest,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiHeader,
  ApiParam,
} from '@nestjs/swagger';
import { Request } from 'express';
import { ResponseMessage, HateoasLinks, Idempotent, Roles } from '@common/decorators';
import { IdempotencyInterceptor } from '@common/interceptors/idempotency.interceptor';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { UserRole } from '@common/enums/roles.enum';
import { PaymentRequestsService } from '../services/payment-requests.service';
import {
  CreatePaymentRequestDto,
  FundPaymentRequestDto,
  QueryPaymentRequestsDto,
} from '../dtos/payment-requests.dto';
import { DisputePaymentRequestDto } from '../dtos/assistant-payment-requests.dto';

interface AuthenticatedRequest extends Request {
  user: { id: string; email: string; roles: string[] };
}

@ApiTags('Payment Requests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.USER)
@Controller('payment-requests')
export class UserPaymentRequestsController {
  constructor(
    private readonly paymentRequestsService: PaymentRequestsService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Submit a new payment request' })
  @ApiHeader({
    name: 'X-Idempotency-Key',
    required: true,
    description: 'Client-generated UUID to prevent duplicate submissions',
    example: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  })
  @UseInterceptors(IdempotencyInterceptor)
  @Idempotent({ required: true })
  @ResponseMessage('Payment request created successfully')
  @HateoasLinks((data: { _id: string }, req) => ({
    fund: {
      href: `${req.protocol}://${req.get('host')}/api/v1/payment-requests/${data._id}/fund`,
      method: 'POST',
      title: 'Fund this payment request',
    },
    status: {
      href: `${req.protocol}://${req.get('host')}/api/v1/payment-requests/${data._id}`,
      method: 'GET',
      title: 'Check request status',
    },
  }))
  async create(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: CreatePaymentRequestDto,
  ) {
    const idempotencyKey = req.headers['x-idempotency-key'] as string;
    return this.paymentRequestsService.create(req.user.id, dto, idempotencyKey);
  }

  @Post(':id/fund')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Fund a payment request',
    description:
      'WALLET: debits wallet and executes SafeHaven transfer immediately. BANK_TRANSFER: marks request as FUNDING_INITIATED and returns virtual account details.',
  })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request funded')
  @HateoasLinks((data: { _id?: string; status?: string }, req) => ({
    status: {
      href: `${req.protocol}://${req.get('host')}/api/v1/payment-requests/${data._id ?? ''}`,
      method: 'GET',
      title: 'Check request status',
    },
  }))
  async fund(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: FundPaymentRequestDto,
  ) {
    return this.paymentRequestsService.fund(req.user.id, id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List all payment requests for the authenticated user' })
  @ResponseMessage('Payment requests retrieved successfully')
  async findAll(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: QueryPaymentRequestsDto,
  ) {
    return this.paymentRequestsService.findAll(req.user.id, query);
  }

  /** @deprecated Use GET :id/view instead */
  @Get(':id')
  @Header('Deprecation', 'true')
  @ApiOperation({ summary: '[DEPRECATED] Get a single payment request by ID — use GET :id/view' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request retrieved successfully')
  @HateoasLinks((data: { _id: string; status: string }, req) => ({
    fund: {
      href: `${req.protocol}://${req.get('host')}/api/v1/payment-requests/${data._id}/fund`,
      method: 'POST',
      title: 'Fund this payment request',
    },
    cancel: {
      href: `${req.protocol}://${req.get('host')}/api/v1/payment-requests/${data._id}`,
      method: 'DELETE',
      title: 'Cancel this payment request',
    },
  }))
  async findOne(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.findOne(req.user.id, id);
  }

  @Get(':id/view')
  @ApiOperation({ summary: 'Get a single payment request by ID' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request retrieved successfully')
  async getOne(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.findOne(req.user.id, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a payment request',
    description: 'Only PENDING or FUNDING_INITIATED requests can be cancelled.',
  })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request cancelled')
  async cancel(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.cancel(req.user.id, id);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm receipt — releases commission to the assistant' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request confirmed successfully')
  async confirm(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.confirmCompletion(req.user.id, id);
  }

  @Post(':id/dispute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dispute a completed request — triggers admin review' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Dispute submitted successfully')
  async dispute(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: DisputePaymentRequestDto,
  ) {
    return this.paymentRequestsService.disputeCompletion(req.user.id, id, dto.reason);
  }
}
