import { Controller, Get, Patch, Body, Param, UseGuards, Query } from '@nestjs/common';
import { KYCService } from '../services/kyc.service';
import { CurrentUser, Roles, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '@common/guards/roles.guard';
import { UserRole } from '@common/enums/roles.enum';
import { VerificationStatus } from '../schemas/kyc-document.schema';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

@ApiTags('Admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.CUSTOMER_SERVICE)
@Controller('admin/kyc')
export class AdminKYCController {
  constructor(private readonly kycService: KYCService) {}

  @Get('pending')
  @ApiOperation({ summary: 'List all pending KYC documents' })
  @ResponseMessage('Pending documents retrieved successfully')
  async getPending() {
    return this.kycService.getPendingDocuments();
  }

  @Get('logs')
  @ApiOperation({ summary: 'List all KYC documents with pagination' })
  @ResponseMessage('KYC documents retrieved successfully')
  async getLogs(
    @Query('page') page: string = '1',
    @Query('limit') limit: string = '50',
    @Query('status') status?: VerificationStatus,
  ) {
    return this.kycService.getAllDocuments(Number(page), Number(limit), status);
  }

  @Patch('documents/:id/review')
  @ApiOperation({ summary: 'Approve or Reject a KYC document' })
  @ResponseMessage('Document review completed')
  async review(
    @Param('id') documentId: string,
    @CurrentUser('id') adminId: string,
    @Body() body: { status: VerificationStatus; reason?: string },
  ) {
    return this.kycService.reviewDocument(documentId, adminId, body.status, body.reason);
  }

  @Patch('documents/batch-review')
  @ApiOperation({ summary: 'Approve or Reject a batch of KYC documents' })
  @ResponseMessage('Batch document review completed')
  async batchReview(
    @CurrentUser('id') adminId: string,
    @Body() body: { documentIds: string[]; status: VerificationStatus; reason?: string },
  ) {
    return this.kycService.reviewDocumentsBatch(body.documentIds, adminId, body.status, body.reason);
  }
}
