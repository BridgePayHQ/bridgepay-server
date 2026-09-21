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
import { importEsmModule } from '@common/utils/import-esm';
import { basename, extname } from 'path';

interface FileTypeModule {
  fileTypeFromBuffer(
    input: Uint8Array | ArrayBuffer,
  ): Promise<{ ext: string; mime: string } | undefined>;
}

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
          'image/heic',
          'image/heif',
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
    const fileType = await importEsmModule<FileTypeModule>('file-type');
    const trueType = await fileType.fileTypeFromBuffer(file.buffer);
    if (!trueType) {
      throw new BadRequestException('Invalid file: unable to determine true file signature (magic bytes).');
    }

    const allowedMimes = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/heic',
      'image/heif',
      'application/pdf',
    ];

    if (!allowedMimes.includes(trueType.mime)) {
      throw new BadRequestException(`Security alert: true file type (${trueType.mime}) does not match allowed types.`);
    }

    // 2. Extension validation (prevent extension spoofing/hijacking).
    // iOS camera captures and its Photos picker commonly hand back HEIC/HEIF
    // bytes even when named/declared as .jpg (Apple's default photo format) —
    // that's legitimate, not spoofing, since storage.service.ts always
    // transcodes HEIC/HEIF input to real JPEG before it's stored. Genuine
    // spoofing (e.g. a renamed .exe) still can't produce a HEIC/JPEG/PNG/etc.
    // magic-byte match, so this stays safe.
    const extensionMimeMap: Record<string, string[]> = {
      '.jpg': ['image/jpeg', 'image/heic', 'image/heif'],
      '.jpeg': ['image/jpeg', 'image/heic', 'image/heif'],
      '.png': ['image/png'],
      '.webp': ['image/webp'],
      '.gif': ['image/gif'],
      '.heic': ['image/heic', 'image/heif'],
      '.heif': ['image/heif', 'image/heic'],
      '.pdf': ['application/pdf'],
    };

    const fileExtension = extname(file.originalname).toLowerCase();
    const expectedMimes = extensionMimeMap[fileExtension];
    if (!expectedMimes || !expectedMimes.includes(trueType.mime)) {
      const declaredImage = file.mimetype.startsWith('image/');
      const actualImage = trueType.mime.startsWith('image/');
      if (!declaredImage || !actualImage) {
        throw new BadRequestException(`Security alert: file extension (${fileExtension}) does not match its real binary contents (${trueType.mime}).`);
      }

      // Mobile photo pickers may crop/convert an image while retaining the
      // original filename (for example JPEG bytes with a .heic name). The
      // magic-byte check above is authoritative, so normalize legitimate
      // image metadata rather than rejecting a safe converted image.
      const canonicalImageExtensions: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
        'image/heic': '.heic',
        'image/heif': '.heif',
      };
      const canonicalExtension = canonicalImageExtensions[trueType.mime];
      const stem = basename(file.originalname, fileExtension) || 'upload';
      file.originalname = `${stem}${canonicalExtension}`;
    }

    file.mimetype = trueType.mime;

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
