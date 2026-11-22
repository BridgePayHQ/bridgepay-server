import { Controller, Get, Patch, Body, Param, UseGuards, Query } from '@nestjs/common';
import { KYCService } from '../services/kyc.service';
import { CurrentUser, Roles, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '@common/guards/roles.guard';
import { KYC_REVIEW_ROLES, UserRole } from '@common/enums/roles.enum';
import { VerificationStatus } from '../schemas/kyc-document.schema';
import { BatchReviewKycDocumentsDto, ReviewKycDocumentDto } from '../dtos/review-document.dto';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

/**
 * Only reviewers see ID photos and selfies: Customer Support can tell a
 * customer where their KYC stands without seeing the documents.
 */
function canSeeIdFiles(roles: UserRole[] | undefined): boolean {
  return (roles ?? []).some((r) => KYC_REVIEW_ROLES.includes(r));
}

@ApiTags('Admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
// Support can see where a customer's KYC stands; only compliance decides it.
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.COMPLIANCE_LEAD, UserRole.CUSTOMER_SERVICE)
@Controller('admin/kyc')
export class AdminKYCController {
  constructor(private readonly kycService: KYCService) {}

  @Get('pending')
  @ApiOperation({ summary: 'List all pending KYC documents' })
  @ResponseMessage('Pending documents retrieved successfully')
  async getPending(@CurrentUser('roles') roles?: UserRole[]) {
    return this.kycService.getPendingDocuments(canSeeIdFiles(roles));
  }

  @Get('logs')
  @ApiOperation({ summary: 'List all KYC documents with pagination' })
  @ResponseMessage('KYC documents retrieved successfully')
  async getLogs(
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '50',
    @Query('status') status?: VerificationStatus,
    @CurrentUser('roles') roles?: UserRole[],
  ) {
    return this.kycService.getAllDocuments(Number(page), Number(limit), status, canSeeIdFiles(roles));
  }

  @Patch('documents/:id/review')
  @Roles(...KYC_REVIEW_ROLES)
  @ApiOperation({
    summary: 'Approve or Reject a KYC document',
    description: 'Rejecting needs a reason and a next step; both are sent to the customer.',
  })
  @ResponseMessage('Document review completed')
  async review(
    @Param('id') documentId: string,
    @CurrentUser('id') adminId: string,
    @Body() body: ReviewKycDocumentDto,
  ) {
    return this.kycService.reviewDocument(documentId, adminId, body.status, body.reason, body.next_step);
  }

  @Patch('documents/batch-review')
  @Roles(...KYC_REVIEW_ROLES)
  @ApiOperation({ summary: 'Approve or Reject a batch of KYC documents' })
  @ResponseMessage('Batch document review completed')
  async batchReview(
    @CurrentUser('id') adminId: string,
    @Body() body: BatchReviewKycDocumentsDto,
  ) {
    return this.kycService.reviewDocumentsBatch(
      body.documentIds,
      adminId,
      body.status,
      body.reason,
      body.next_step,
    );
  }
}
