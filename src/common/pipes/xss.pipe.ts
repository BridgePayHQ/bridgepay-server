import {
  PipeTransform,
  Injectable,
  ArgumentMetadata,
  BadRequestException,
} from '@nestjs/common';

@Injectable()
export class XssSanitizationPipe implements PipeTransform<unknown, unknown> {
  // Fields that are permitted to contain special characters (like passwords)
  private readonly excludedFields = new Set([
    'password',
    'old_password',
    'new_password',
    'pin',
    'otp',
    'code',
  ]);

  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body' && metadata.type !== 'query' && metadata.type !== 'param') {
      return value;
    }

    if (value !== undefined && value !== null) {
      this.sanitize(value);
    }

    return value;
  }

  private sanitize(obj: unknown, keyName?: string): void {
    if (keyName && this.excludedFields.has(keyName)) {
      return;
    }

    if (typeof obj === 'string') {
      if (/[<>]|javascript:/i.test(obj)) {
        throw new BadRequestException('Input cannot contain HTML tags or script references');
      }
    } else if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        this.sanitize(obj[i], keyName);
      }
    } else if (obj !== null && typeof obj === 'object') {
      const record = obj as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        this.sanitize(record[key], key);
      }
    }
  }
}
