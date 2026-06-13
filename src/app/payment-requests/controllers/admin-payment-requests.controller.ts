import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { ResponseMessage, Roles } from '@common/decorators';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { UserRole } from '@common/enums/roles.enum';
import { PaymentRequestsService } from '../services/payment-requests.service';
import {
  AdminQueryPaymentRequestsDto,
  AssignPaymentRequestDto,
  AdminCancelPaymentRequestDto,
} from '../dtos/admin-payment-requests.dto';

@ApiTags('Admin — Payment Requests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@Controller('admin/payment-requests')
export class AdminPaymentRequestsController {
  constructor(
    private readonly paymentRequestsService: PaymentRequestsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List all payment requests with optional filters' })
  @ResponseMessage('Payment requests retrieved successfully')
  async findAll(@Query() query: AdminQueryPaymentRequestsDto) {
    return this.paymentRequestsService.adminFindAll(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single payment request by ID' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request retrieved successfully')
  async findOne(@Param('id') id: string) {
    return this.paymentRequestsService.adminFindOne(id);
  }

  @Post(':id/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign a funded request to a specific payment assistant' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request assigned successfully')
  async assign(
    @Param('id') id: string,
    @Body() dto: AssignPaymentRequestDto,
  ) {
    return this.paymentRequestsService.adminAssign(id, dto);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a payment request — issues a refund if the request was already funded',
  })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request cancelled')
  async cancel(
    @Param('id') id: string,
    @Body() dto: AdminCancelPaymentRequestDto,
  ) {
    return this.paymentRequestsService.adminCancel(
      id,
      dto.reason ?? 'Cancelled by admin',
    );
  }
}
