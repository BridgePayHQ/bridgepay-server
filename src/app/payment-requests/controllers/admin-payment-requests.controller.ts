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
  Headers,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
  ApiHeader,
} from '@nestjs/swagger';
import { Idempotent, ResponseMessage, Roles } from '@common/decorators';
import { IdempotencyInterceptor } from '@common/interceptors/idempotency.interceptor';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { UserRole } from '@common/enums/roles.enum';
import { PaymentRequestsService } from '../services/payment-requests.service';
import {
  AdminCreatePaymentRequestDto,
  AdminQueryPaymentRequestsDto,
  AssignPaymentRequestDto,
  AdminCancelPaymentRequestDto,
  GetAssistantsDto,
  InviteAssistantDto,
} from '../dtos/admin-payment-requests.dto';
import { ResolveDisputeDto } from '../dtos/assistant-payment-requests.dto';
import { CurrentUser } from '@common/decorators';
import { canSeeRevenue } from '@common/utils/revenue-visibility';

type Staff = { roles?: UserRole[] };

@ApiTags('Admin — Payment Requests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@Controller('admin/payment-requests')
export class AdminPaymentRequestsController {
  constructor(
    private readonly paymentRequestsService: PaymentRequestsService,
  ) {}

  // ─── Payment Requests ────────────────────────────────────────────────────

  @Get()
  // Read-only for support (finding a customer's request); actions stay with admins.
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'List all payment requests with optional filters' })
  @ResponseMessage('Payment requests retrieved successfully')
  async findAll(@Query() query: AdminQueryPaymentRequestsDto, @CurrentUser() staff: Staff) {
    const result = await this.paymentRequestsService.adminFindAll(query);
    if (canSeeRevenue(staff?.roles)) return result;
    // Customer Support: the assistant's commission (and so BridgePay's net) stays hidden.
    return { ...result, docs: result.docs.map((d) => ({ ...d, commission_kobo: null })) };
  }

  // ─── Payment Assistants ─────────────────────────────────────────────────
  // IMPORTANT: all assistant routes must be declared BEFORE @Get(':id') so
  // the static segment "assistants" is not swallowed by the dynamic param.

  @Get('metrics')
  @Roles(
    UserRole.ADMIN,
    UserRole.SUPER_ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
    UserRole.CUSTOMER_SERVICE,
  )
  @ApiOperation({
    summary: 'Get payment request metrics (counts by status + total volume)',
  })
  @ResponseMessage('Payment request metrics retrieved successfully')
  async getMetrics(@CurrentUser() staff: Staff) {
    const metrics = await this.paymentRequestsService.getPaymentRequestMetrics();
    return canSeeRevenue(staff?.roles) ? metrics : { ...metrics, totalRevenueNgn: null };
  }

  @Get('assistants/metrics')
  @ApiOperation({ summary: 'Get payment assistant metrics (total, active, inactive)' })
  @ResponseMessage('Payment assistant metrics retrieved successfully')
  async getAssistantsMetrics() {
    return this.paymentRequestsService.getAssistantsMetrics();
  }

  @Post('assistants/invite')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Invite a new payment assistant — sends a registration link by email' })
  @ResponseMessage('Invitation sent successfully')
  async inviteAssistant(
    @CurrentUser('id') adminId: string,
    @Body() dto: InviteAssistantDto,
  ) {
    return this.paymentRequestsService.inviteAssistant(adminId, dto);
  }

  @Get('assistants')
  @ApiOperation({ summary: 'List all payment assistants with optional filters' })
  @ResponseMessage('Payment assistants retrieved successfully')
  async getAssistants(@Query() query: GetAssistantsDto) {
    return this.paymentRequestsService.getAssistants(query);
  }

  @Get('assistants/:id')
  // Support sees who a request is assigned to (read-only).
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'Get a single payment assistant by ID' })
  @ApiParam({ name: 'id', description: 'Payment assistant ID' })
  @ResponseMessage('Payment assistant retrieved successfully')
  async getAssistantById(@Param('id') id: string) {
    return this.paymentRequestsService.getAssistantById(id);
  }

  @Patch('assistants/:id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Suspend a payment assistant account' })
  @ApiParam({ name: 'id', description: 'Payment assistant ID' })
  @ResponseMessage('Payment assistant suspended successfully')
  async suspendAssistant(@Param('id') id: string) {
    return this.paymentRequestsService.suspendAssistant(id);
  }

  @Patch('assistants/:id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a payment assistant account' })
  @ApiParam({ name: 'id', description: 'Payment assistant ID' })
  @ResponseMessage('Payment assistant deactivated successfully')
  async deactivateAssistant(@Param('id') id: string) {
    return this.paymentRequestsService.deactivateAssistant(id);
  }

  @Patch('assistants/:id/activate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Activate a restricted payment assistant account' })
  @ApiParam({ name: 'id', description: 'Payment assistant ID' })
  @ResponseMessage('Payment assistant activated successfully')
  async activateAssistant(@Param('id') id: string) {
    return this.paymentRequestsService.activateAssistant(id);
  }

  // ─── Payment Request — created by staff for a customer ───────────────────

  @Post()
  // Support desk: staff fill the request in; the customer approves it in
  // their app with their PIN (that is when their money is held).
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'Create a payment request on behalf of a customer, for them to approve in their app' })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'Client-generated UUID to prevent duplicate submissions' })
  @UseInterceptors(IdempotencyInterceptor)
  @Idempotent({ required: true })
  @ResponseMessage('Payment request created. The customer has been asked to approve it.')
  async createForCustomer(
    @Body() dto: AdminCreatePaymentRequestDto,
    @CurrentUser('id') adminId: string,
    @Headers('x-idempotency-key') idempotencyKey: string,
  ) {
    return this.paymentRequestsService.adminCreate(adminId, dto, idempotencyKey);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({
    summary: 'Mark a staff-created request completed after confirming with the customer (releases the commission)',
  })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request marked completed')
  async confirm(@Param('id') id: string, @CurrentUser('id') adminId: string, @CurrentUser() staff: Staff) {
    const pr = await this.paymentRequestsService.adminConfirm(adminId, id);
    return canSeeRevenue(staff?.roles) ? pr : { ...pr, commission_kobo: null };
  }

  // ─── Payment Request — single + actions ──────────────────────────────────

  @Get(':id')
  // Read-only for support (finding a customer's request); actions stay with admins.
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'Get a single payment request by ID' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Payment request retrieved successfully')
  async findOne(@Param('id') id: string, @CurrentUser() staff: Staff) {
    const pr = await this.paymentRequestsService.adminFindOne(id);
    return canSeeRevenue(staff?.roles) ? pr : { ...pr, commission_kobo: null };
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

  @Post(':id/resolve-dispute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a disputed payment request — complete (pay commission) or refund' })
  @ApiParam({ name: 'id', description: 'Payment request ID' })
  @ResponseMessage('Dispute resolved successfully')
  async resolveDispute(
    @Param('id') id: string,
    @Body() dto: ResolveDisputeDto,
  ) {
    return this.paymentRequestsService.adminResolveDispute(id, dto.outcome, dto.note);
  }
}
