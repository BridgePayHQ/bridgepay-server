import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  IMailOptions,
  IEmailTrackingInfo,
  IEmailProviderConfig,
  EmailProvider,
} from './interfaces/mail.interface';
import { ResendMailProvider } from './providers/resend.provider';
import { MailEvents, SendBulkMailEvent, SendMailEvent } from './events/mail.events';

@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private provider: ResendMailProvider;

  constructor(
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit() {
    const resendApiKey = this.configService.get<string>('RESEND_API_KEY');

    if (!resendApiKey) {
      throw new Error('RESEND_API_KEY is required for the mail service.');
    }

    const senderEmail =
      this.configService.get<string>('RESEND_SENDER_EMAIL') ??
      'no-reply@alerts.bridgepay.com.ng';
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

    this.provider = new ResendMailProvider(resendConfig);
    const valid = await this.provider.validateConfig();
    if (!valid) {
      throw new Error('Resend provider validation failed. Check your API key.');
    }

    this.logger.log('Resend provider initialized');
  }

  async sendMail(options: IMailOptions): Promise<IEmailTrackingInfo> {
    const mailOptions: IMailOptions = {
      ...options,
      from:
        options.from ??
        this.configService.get<string>('MAIL_FROM', 'no-reply@bridgepay.com.ng'),
    };

    return this.provider.sendMail(mailOptions);
  }

  /**
   * Fire-and-forget bulk mail via the event system.
   * Batching and rate-limiting are handled by MailEventListener.
   */
  emitBulkMail(
    baseOptions: Omit<IMailOptions, 'to'>,
    recipients: string[],
    batchSize: number = 50,
  ): void {
    this.eventEmitter.emit(
      MailEvents.SEND_BULK,
      new SendBulkMailEvent(baseOptions, recipients, batchSize),
    );
  }

  /**
   * Fire-and-forget single mail via the event system.
   * Useful when the caller does not need to await delivery.
   */
  emitMail(options: IMailOptions): void {
    this.eventEmitter.emit(MailEvents.SEND_SINGLE, new SendMailEvent(options));
  }
}
