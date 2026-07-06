import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { extname } from 'path';

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly s3Client: S3Client;
  private readonly bucketName: string;

  private readonly basePath: string;
  private readonly urlExpires: number;

  constructor(private readonly configService: ConfigService) {
    this.s3Client = new S3Client({
      region: this.configService.get<string>('AWS_REGION')!,
      credentials: {
        accessKeyId: this.configService.get<string>('AWS_ACCESS_KEY_ID')!,
        secretAccessKey: this.configService.get<string>('AWS_SECRET_ACCESS_KEY')!,
      },
    });

    this.bucketName = this.configService.get<string>('AWS_S3_BUCKET_NAME')!;
    this.basePath = (this.configService.get<string>('AWS_S3_BASE_PATH') ?? 'uploads').replace(/\/$/, '');
    this.urlExpires = parseInt(this.configService.get<string>('AWS_S3_EXPIRES') ?? '604800', 10);
  }

  async uploadFile(file: Express.Multer.File, folder?: string): Promise<{ url: string; key: string; size: number }> {
    folder ??= this.basePath;
    let fileExtension = extname(file.originalname).toLowerCase();

    let buffer = file.buffer;
    let mimetype = file.mimetype;

    // Process images with Sharp
    if (file.mimetype.startsWith('image/') && fileExtension !== '.gif') {
      try {
        const image = sharp(file.buffer);
        const metadata = await image.metadata();
        const resized = image.resize(1200, 1200, { fit: 'inside', withoutEnlargement: true });

        // HEIC/HEIF (sharp reports both as format "heif") isn't broadly
        // compatible with browsers/S3 previews — always normalize it to a
        // real JPEG, regardless of what extension/mimetype the original
        // asset claimed (iOS camera/Photos captures routinely mislabel HEIC
        // bytes as .jpg).
        if (metadata.format === 'heif') {
          buffer = await resized.jpeg({ quality: 85 }).toBuffer();
          mimetype = 'image/jpeg';
          fileExtension = '.jpg';
        } else {
          buffer = await resized.toBuffer();
          mimetype = metadata.format ? `image/${metadata.format}` : file.mimetype;
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(`Sharp processing failed: ${msg}`);
        throw new BadRequestException(`Invalid image buffer: failed to process or optimize image. Details: ${msg}`);
      }
    }

    const fileName = `${uuidv4()}${fileExtension}`;
    const key = `${folder}/${fileName}`;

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

      const url = await getSignedUrl(
        this.s3Client,
        new GetObjectCommand({ Bucket: this.bucketName, Key: key }),
        { expiresIn: this.urlExpires },
      );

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

  async getFileUrl(key: string): Promise<string> {
    return getSignedUrl(
      this.s3Client,
      new GetObjectCommand({ Bucket: this.bucketName, Key: key }),
      { expiresIn: this.urlExpires },
    );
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
