import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { extname } from 'path';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly s3Client: S3Client;
  private readonly bucketName: string;
  private readonly baseUrl: string;

  constructor(private readonly configService: ConfigService) {
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    
    this.s3Client = new S3Client({
      region: this.configService.get<string>('AWS_REGION')!,
      credentials: {
        accessKeyId: this.configService.get<string>('AWS_ACCESS_KEY_ID')!,
        secretAccessKey: this.configService.get<string>('AWS_SECRET_ACCESS_KEY')!,
      },
    });

    this.bucketName = isProd 
      ? this.configService.get<string>('AWS_S3_BUCKET_NAME')!
      : this.configService.get<string>('TEST_AWS_S3_BUCKET_NAME')!;
      
    this.baseUrl = isProd
      ? this.configService.get<string>('AWS_S3_BASE_URL')!
      : this.configService.get<string>('TEST_AWS_S3_BASE_URL')!;
  }

  async uploadFile(file: Express.Multer.File, folder = 'uploads'): Promise<{ url: string; key: string; size: number }> {
    const fileExtension = extname(file.originalname).toLowerCase();
    const fileName = `${uuidv4()}${fileExtension}`;
    const key = `${folder}/${fileName}`;

    let buffer = file.buffer;
    let mimetype = file.mimetype;

    // Process images with Sharp
    if (file.mimetype.startsWith('image/') && fileExtension !== '.gif') {
      try {
        const image = sharp(file.buffer);
        const metadata = await image.metadata();
        
        buffer = await image
          .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
          .toBuffer();
        
        mimetype = metadata.format ? `image/${metadata.format}` : file.mimetype;
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(`Sharp processing failed: ${msg}`);
        // Fallback to original buffer if sharp fails
      }
    }

    try {
      const upload = new Upload({
        client: this.s3Client,
        params: {
          Bucket: this.bucketName,
          Key: key,
          Body: buffer,
          ContentType: mimetype,
        },
      });

      await upload.done();
      
      const url = `${this.baseUrl}/${key}`;
      
      return {
        url,
        key,
        size: buffer.length,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`S3 upload failed: ${msg}`);
      throw new BadRequestException(`File upload failed: ${msg}`);
    }
  }

  async deleteFile(key: string): Promise<void> {
    try {
      await this.s3Client.send(
        new DeleteObjectCommand({
          Bucket: this.bucketName,
          Key: key,
        }),
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`S3 deletion failed: ${msg}`);
    }
  }
}
