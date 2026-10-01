import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

/**
 * Private storage for registration documents. Unlike the shared
 * /storage/upload (which hands out week-long links), nothing here has a
 * public URL: the admin API reads the file and streams it to operations.
 *
 * S3 (`AWS_S3_BUCKET_NAME`, encrypted at rest) when configured; outside
 * production without a bucket, a folder on this machine so the flow can be
 * tried locally.
 */
@Injectable()
export class MerchantDocumentStore {
  private readonly logger = new Logger(MerchantDocumentStore.name);
  private s3: S3Client | null = null;

  constructor(private readonly config: ConfigService) {}

  private get bucket(): string | null {
    return this.config.get<string>('AWS_S3_BUCKET_NAME') || null;
  }

  private client(): S3Client {
    this.s3 ??= new S3Client({
      region: this.config.get<string>('AWS_REGION')!,
      credentials: {
        accessKeyId: this.config.get<string>('AWS_ACCESS_KEY_ID')!,
        secretAccessKey: this.config.get<string>('AWS_SECRET_ACCESS_KEY')!,
      },
    });
    return this.s3;
  }

  private localPath(key: string): string {
    if (this.config.get<string>('NODE_ENV') === 'production') {
      throw new ServiceUnavailableException(
        'Document storage isn’t set up yet. Please try again later.',
      );
    }
    return join(tmpdir(), 'bridgepay-merchant-documents', key);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const bucket = this.bucket;
    if (bucket) {
      try {
        await this.client().send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            ServerSideEncryption: 'AES256',
          }),
        );
      } catch (err) {
        // The provider's message (keys, buckets) is not for the organisation.
        this.logger.error(
          `Saving document ${key} to S3 failed: ${(err as Error).message}`,
        );
        throw new ServiceUnavailableException(
          'The document couldn’t be saved. Please try again in a few minutes.',
        );
      }
      return;
    }
    const path = this.localPath(key);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, body);
    this.logger.warn(`[NO AWS_S3_BUCKET_NAME] Document kept locally: ${path}`);
  }

  async get(key: string): Promise<Buffer> {
    const bucket = this.bucket;
    if (bucket) {
      const result = await this.client().send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
      );
      const bytes = await result.Body!.transformToByteArray();
      return Buffer.from(bytes);
    }
    return fs.readFile(this.localPath(key));
  }
}
