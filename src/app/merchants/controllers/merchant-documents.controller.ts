import {
  Controller,
  Get,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import {
  MerchantDocumentsService,
  UploadedDocumentFile,
} from '../services/merchant-documents.service';
import { MAX_DOCUMENT_BYTES } from '../documents';

/** The organisation's registration documents (Settings → Documents). */
@ApiTags('Merchant Documents')
@Controller('merchant/documents')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantDocumentsController {
  constructor(private readonly documents: MerchantDocumentsService) {}

  @Get()
  @ApiOperation({
    summary:
      'The documents this organisation must provide, and their review status',
  })
  @ResponseMessage('Documents retrieved')
  async list(@CurrentUser('id') staffId: string) {
    return this.documents.list(staffId);
  }

  @Post(':kind')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Upload (or replace) one document (Super Admin or admin)',
    description:
      'multipart/form-data with `file`: a PDF, JPG, PNG or WebP up to 10 MB.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      // One file, held in memory; anything bigger is cut off by multer.
      limits: { fileSize: MAX_DOCUMENT_BYTES + 1, files: 1 },
    }),
  )
  @ResponseMessage('Document uploaded')
  async upload(
    @CurrentUser('id') staffId: string,
    @Param('kind') kind: string,
    @UploadedFile() file: UploadedDocumentFile | undefined,
  ) {
    return this.documents.upload(staffId, kind, file);
  }
}
