import * as moment from 'moment';
import { Logger } from '@nestjs/common';
import {
  IMailOptions,
  IEmailTrackingInfo,
  IEmailTemplate,
  IEmailProviderConfig,
} from '../interfaces/mail.interface';

export abstract class BaseMailProvider {
  protected readonly logger: Logger;
  protected readonly config: IEmailProviderConfig;
  private retryCount: number = 0;

  constructor(config: IEmailProviderConfig) {
    this.config = config;
    this.logger = new Logger(this.constructor.name);
  }

  abstract sendMail(options: IMailOptions): Promise<IEmailTrackingInfo>;
  abstract validateConfig(): Promise<boolean>;
  abstract upsertTemplate(
    template: Omit<IEmailTemplate, 'createdAt' | 'updatedAt'>,
  ): Promise<IEmailTemplate>;

  protected async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation();
      this.retryCount = 0;
      return result;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(`Email operation failed: ${err.message}`, err.stack);

      if (this.retryCount < (this.config.maxRetries ?? 3)) {
        this.retryCount++;
        const delay = (this.config.retryDelay ?? 1000) * this.retryCount;
        this.logger.warn(`Retrying in ${delay}ms (attempt ${this.retryCount})`);
        await new Promise((resolve) => setTimeout(resolve, delay));
        return this.withRetry(operation);
      }

      this.retryCount = 0;
      throw new Error(
        `Max retries (${this.config.maxRetries ?? 3}) exceeded: ${err.message}`,
      );
    }
  }

  protected formatTrackingInfo(
    messageId: string,
    status: IEmailTrackingInfo['status'],
    details?: Record<string, any>,
  ): IEmailTrackingInfo {
    return {
      messageId,
      status,
      timestamp: moment.utc().toDate(),
      provider: this.config.provider,
      details,
    };
  }

  protected validateMailOptions(options: IMailOptions): void {
    if (!options.to) {
      throw new Error('Recipient (to) is required');
    }
    if (!options.subject) {
      throw new Error('Subject is required');
    }
    if (!options.html && !options.text) {
      throw new Error('Either html or text content is required');
    }
  }
}
