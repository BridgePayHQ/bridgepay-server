import { Controller, Get, Post, Put, Body, UseGuards, Param } from '@nestjs/common';
import { KYCService } from '../services/kyc.service';
import { TierService } from '../services/tier.service';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { KYCDocumentType } from '../schemas/kyc-document.schema';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

import { UsersService } from '../../../users/services/users.service';

@ApiTags('KYC')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('kyc')
export class KYCController {
  constructor(
    private readonly kycService: KYCService,
    private readonly tierService: TierService,
    private readonly usersService: UsersService,
  ) {}

  @Get('tiers')
  @ApiOperation({ summary: 'Get all available tiers and their limits' })
  @ResponseMessage('Tiers retrieved successfully')
  async getTiers(@CurrentUser('id') userId: string) {
    const [user, documents] = await Promise.all([
      this.usersService.getUserWithAddress(userId),
      this.kycService.getUserDocuments(userId),
    ]);

    const tiers = await this.tierService.getAllTiersForUser(user, documents);

    return {
      tiers,
      current_tier: user?.tier ?? 0,
    };
  }

  @Get('status')
  @ApiOperation({ summary: 'Get current user KYC status and documents' })
  @ResponseMessage('KYC status retrieved successfully')
  async getStatus(@CurrentUser('id') userId: string) {
    const documents = await this.kycService.getUserDocuments(userId);
    return {
      documents,
    };
  }

  @Post('documents')
  @ApiOperation({
    summary: 'Submit a KYC document',
    description: 'Upload one or more files for a KYC document type. Pass the full upload response objects in the `files` array.',
  })
  @ResponseMessage('Document submitted successfully')
  async submitDocument(
    @CurrentUser('id') userId: string,
    @Body() body: { type: KYCDocumentType; files: Record<string, any>[]; document_number?: string; metadata?: Record<string, any> },
  ) {
    return this.kycService.submitDocument(userId, body.type, body.files, body.document_number, body.metadata);
  }

  @Put('documents/:id')
  @ApiOperation({
    summary: 'Update a pending or rejected KYC document',
    description: 'Update the files and metadata for an existing document in review or rejected state.',
  })
  @ResponseMessage('Document updated successfully')
  async updateDocument(
    @CurrentUser('id') userId: string,
    @Param('id') documentId: string,
    @Body() body: { type: KYCDocumentType; files: Record<string, any>[]; document_number?: string; metadata?: Record<string, any> },
  ) {
    return this.kycService.updateDocument(userId, documentId, body.type, body.files, body.document_number, body.metadata);
  }
}
