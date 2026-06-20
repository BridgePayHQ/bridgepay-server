import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { Request } from 'express';
import { ResponseMessage, Roles } from '@common/decorators';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { UserRole } from '@common/enums/roles.enum';
import { PaymentRequestsService } from '../services/payment-requests.service';
import { QueryPaymentRequestsDto } from '../dtos/payment-requests.dto';
import {
  CompletePaymentRequestDto,
  RejectPaymentRequestDto,
  SavePaymentRequestDetailsDto,
  AssistantHistoryQueryDto,
} from '../dtos/assistant-payment-requests.dto';

interface AuthenticatedRequest extends Request {
  user: { id: string; email: string; roles: string[] };
}

@ApiTags('Payment Requests — Assistant')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.PAYMENT_ASSISTANT)
@Controller('payment-requests')
export class AssistantPaymentRequestsController {
  constructor(
    private readonly paymentRequestsService: PaymentRequestsService,
  ) {}

  @Get('history')
  @ApiOperation({ summary: 'Get payment request history for this assistant with stats' })
  @ResponseMessage('History retrieved successfully')
  async getHistory(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: AssistantHistoryQueryDto,
  ) {
    return this.paymentRequestsService.getAssistantHistory(req.user.id, query);
  }

  @Get('queue')
  @ApiOperation({ summary: 'Get all funded requests available to pick up' })
  @ResponseMessage('Queue retrieved successfully')
  async getQueue(@Query() query: QueryPaymentRequestsDto) {
    return this.paymentRequestsService.getQueue(query);
  }

  @Get('my-queue')
  @ApiOperation({ summary: 'Get all requests currently assigned to me' })
  @ResponseMessage('My queue retrieved successfully')
  async getMyQueue(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: QueryPaymentRequestsDto,
  ) {
    return this.paymentRequestsService.getMyQueue(req.user.id, query);
  }

  @Post(':id/pick')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Claim a funded request to start processing' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request picked successfully')
  async pick(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.pickRequest(req.user.id, id);
  }

  @Post(':id/drop')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Release a request back to the funded queue' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request released back to queue')
  async drop(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.dropRequest(req.user.id, id);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a request as completed and record card details' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request marked as completed')
  async complete(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: CompletePaymentRequestDto,
  ) {
    return this.paymentRequestsService.completeRequest(req.user.id, id, dto);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reject a request and issue a full refund to the user',
  })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request rejected and refund initiated')
  async reject(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: RejectPaymentRequestDto,
  ) {
    return this.paymentRequestsService.rejectRequest(req.user.id, id, dto);
  }

  @Get(':id/detail')
  @ApiOperation({ summary: 'Get a single payment request detail (must be assigned to me or in funded queue)' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request retrieved')
  async getOne(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.getAssistantPaymentRequest(req.user.id, id);
  }

  @Patch(':id/details')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save assistant note and card selection as draft' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Details saved successfully')
  async saveDetails(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: SavePaymentRequestDetailsDto,
  ) {
    return this.paymentRequestsService.saveAssistantDetails(req.user.id, id, dto);
  }

  @Get(':id/credentials')
  @ApiOperation({ summary: 'Retrieve decrypted login credentials for a processing request' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Credentials retrieved')
  async getCredentials(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.paymentRequestsService.getCredentials(req.user.id, id);
  }
}
