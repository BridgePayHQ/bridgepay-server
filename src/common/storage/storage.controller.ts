import {
  Controller,
  Post,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { StorageService } from './storage.service';
import { ResponseMessage } from '@common/decorators';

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

    const result = await this.storageService.uploadFile(file);
    
    return {
      url: result.url,
      key: result.key,
      size: result.size,
      original_name: file.originalname,
      mime_type: file.mimetype,
    };
  }
}
