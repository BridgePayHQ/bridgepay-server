import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IMailOptions,
  IEmailTrackingInfo,
  IEmailProviderConfig,
  EmailProvider,
} from './interfaces/mail.interface';
import { ResendMailProvider } from './providers/resend.provider';
import { NodemailerProvider } from './providers/nodemailer.provider';
import { BaseMailProvider } from './providers/base-mail.provider';

@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private primaryProvider: BaseMailProvider;
  private fallbackProvider: BaseMailProvider;

  constructor(private readonly configService: ConfigService) {}

  async onModuleInit() {
    const resendApiKey = this.configService.get<string>('RESEND_API_KEY');

    if (!resendApiKey) {
      throw new Error('RESEND_API_KEY is required for the mail service.');
    }

    const senderEmail =
      this.configService.get<string>('RESEND_SENDER_EMAIL') ??
      'alerts@alerts.bridgepay.com.ng';
    const senderName =
      this.configService.get<string>('RESEND_SENDER_NAME') ?? 'BridgePay';
    const defaultFrom = `${senderName} <${senderEmail}>`;

    const resendConfig: IEmailProviderConfig = {
      provider: EmailProvider.RESEND,
      apiKey: resendApiKey,
      defaultFrom,
      maxRetries: 3,
      retryDelay: 1000,
    };

    const nodemailerConfig: IEmailProviderConfig = {
      provider: EmailProvider.NODEMAILER,
      apiKey: resendApiKey,
      defaultFrom,
      maxRetries: 3,
      retryDelay: 1000,
    };

    this.primaryProvider = new ResendMailProvider(resendConfig);
    const primaryValid = await this.primaryProvider.validateConfig();
    if (!primaryValid) {
      throw new Error('Resend provider validation failed. Check your API key.');
    }
    this.logger.log('Resend provider initialized');

    this.fallbackProvider = new NodemailerProvider(nodemailerConfig);
    const fallbackValid = await this.fallbackProvider.validateConfig();
    if (!fallbackValid) {
      throw new Error(
        'Nodemailer fallback validation failed. Check SMTP configuration.',
      );
    }
    this.logger.log('Nodemailer fallback provider initialized');
  }

  async sendMail(options: IMailOptions): Promise<IEmailTrackingInfo> {
    const mailOptions = {
      ...options,
      from:
        options.from ??
        this.configService.get<string>(
          'MAIL_FROM',
          'no-reply@bridgepay.com.ng',
        ),
    };

    const mailId = `mail-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

    const toDisplay = Array.isArray(mailOptions.to)
      ? mailOptions.to.join(', ')
      : mailOptions.to;

    try {
      this.logger.debug(
        `[${mailId}] Sending via primary provider to ${toDisplay}`,
      );
      return await this.primaryProvider.sendMail(mailOptions);
    } catch (primaryError: unknown) {
      const primaryMsg =
        primaryError instanceof Error ? primaryError.message : String(primaryError);
      this.logger.warn(
        `[${mailId}] Primary provider failed, falling back: ${primaryMsg}`,
      );

      try {
        this.logger.debug(
          `[${mailId}] Sending via fallback provider to ${toDisplay}`,
        );
        return await this.fallbackProvider.sendMail(mailOptions);
      } catch (fallbackError: unknown) {
        const fallbackMsg =
          fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
        this.logger.error(`[${mailId}] Both providers failed`, {
          primaryError: primaryMsg,
          fallbackError: fallbackMsg,
          recipient: mailOptions.to,
          subject: mailOptions.subject,
        });
        throw new Error(
          `Failed to send email: ${fallbackMsg} (primary also failed: ${primaryMsg})`,
        );
      }
    }
  }

  async sendBulkMail(
    baseOptions: Omit<IMailOptions, 'to'>,
    recipients: string[],
    batchSize: number = 50,
  ): Promise<IEmailTrackingInfo[]> {
    const results: IEmailTrackingInfo[] = [];

    for (let i = 0; i < recipients.length; i += batchSize) {
      const batch = recipients.slice(i, i + batchSize);

      const settled = await Promise.allSettled(
        batch.map((to) => this.sendMail({ ...baseOptions, to })),
      );

      settled.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          results.push(result.value);
        } else {
          this.logger.error(
            `Failed to send to ${batch[index]}: ${result.reason}`,
          );
        }
      });

      // Rate-limit guard between batches
      if (i + batchSize < recipients.length) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    return results;
  }
}
