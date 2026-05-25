import {
  Controller,
  Post,
  Get,
  Query,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiConsumes, ApiBody, ApiQuery } from '@nestjs/swagger';
import { StorageService } from './storage.service';
import { ResponseMessage } from '@common/decorators';
import { extname } from 'path';

@ApiTags('Storage')
@Controller('storage')
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  @Post('upload')
  @ApiOperation({ 
    summary: 'Upload File', 
    description: 'Uploads a file to AWS S3 and returns the public URL. Supports images (auto-optimized) and documents.' 
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 10 * 1024 * 1024, // 10MB
      },
      fileFilter: (req, file, callback) => {
        const allowedMimes = [
          'image/jpeg',
          'image/png',
          'image/webp',
          'image/gif',
          'application/pdf',
        ];
        
        if (allowedMimes.includes(file.mimetype)) {
          callback(null, true);
        } else {
          const logger = new Logger('StorageFilter');
          logger.error(`Rejected file upload with mimetype: ${file.mimetype}`);
          callback(new BadRequestException(`Invalid file type: ${file.mimetype}. Only images and PDFs are allowed.`), false);
        }
      },
    }),
  )
  @ResponseMessage('File uploaded successfully')
  async uploadFile(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }

    // 1. Magic byte validation (verify actual binary signature)
    const { fileTypeFromBuffer } = await import('file-type');
    const trueType = await fileTypeFromBuffer(file.buffer);
    if (!trueType) {
      throw new BadRequestException('Invalid file: unable to determine true file signature (magic bytes).');
    }

    const allowedMimes = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'application/pdf',
    ];

    if (!allowedMimes.includes(trueType.mime)) {
      throw new BadRequestException(`Security alert: true file type (${trueType.mime}) does not match allowed types.`);
    }

    // 2. Extension validation (prevent extension spoofing/hijacking)
    const extensionMimeMap: Record<string, string[]> = {
      '.jpg': ['image/jpeg'],
      '.jpeg': ['image/jpeg'],
      '.png': ['image/png'],
      '.webp': ['image/webp'],
      '.gif': ['image/gif'],
      '.pdf': ['application/pdf'],
    };

    const fileExtension = extname(file.originalname).toLowerCase();
    const expectedMimes = extensionMimeMap[fileExtension];
    if (!expectedMimes || !expectedMimes.includes(trueType.mime)) {
      throw new BadRequestException(`Security alert: file extension (${fileExtension}) does not match its real binary contents (${trueType.mime}).`);
    }

    const result = await this.storageService.uploadFile(file);
    
    return {
      url: result.url,
      key: result.key,
      size: result.size,
      original_name: file.originalname,
      mime_type: file.mimetype,
    };
  }

  @Get('file-url')
  @ApiOperation({
    summary: 'Get File URL',
    description: 'Generates a fresh pre-signed URL for an existing S3 object by key.',
  })
  @ApiQuery({ name: 'key', description: 'The S3 object key returned at upload time', example: 'uploads/abc123.png' })
  @ResponseMessage('File URL generated successfully')
  async getFileUrl(@Query('key') key: string) {
    if (!key) {
      throw new BadRequestException('key is required');
    }
    const url = await this.storageService.getFileUrl(key);
    return { url, key };
  }
}
