import * as moment from 'moment';
import { Resend } from 'resend';
import {
  IMailOptions,
  IEmailTrackingInfo,
  IEmailTemplate,
  IEmailProviderConfig,
  EmailProvider,
  IEmailRecipient,
} from '../interfaces/mail.interface';
import { BaseMailProvider } from './base-mail.provider';

export class ResendMailProvider extends BaseMailProvider {
  private readonly client: Resend;
  private readonly verifiedDomain = 'alerts.bridgepay.com.ng';

  constructor(config: IEmailProviderConfig) {
    super(config);

    if (!config.apiKey) {
      throw new Error('Resend API key is required');
    }

    this.client = new Resend(config.apiKey);
  }

  async sendMail(options: IMailOptions): Promise<IEmailTrackingInfo> {
    this.validateMailOptions(options);

    return this.withRetry(async () => {
      const fromName =
        typeof options.from === 'string' ? 'BridgePay' : options.from;

      const toAddresses = Array.isArray(options.to)
        ? options.to.map((r) =>
            typeof r === 'string' ? r : (r as unknown as IEmailRecipient).email,
          )
        : [
            typeof options.to === 'string'
              ? options.to
              : (options.to as unknown as IEmailRecipient).email,
          ];

      const { data, error } = await this.client.emails.send({
        from: `${fromName} <no-reply@${this.verifiedDomain}>`,
        to: toAddresses,
        subject: options.subject,
        html: options.html,
        text: options.text ?? 'No text content provided',
        ...(options.cc?.length && { cc: options.cc }),
        ...(options.bcc?.length && { bcc: options.bcc }),
        ...(options.replyTo && { reply_to: options.replyTo }),
        ...(options.attachments?.length && {
          attachments: options.attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
          })),
        }),
      });

      if (error) {
        throw new Error(`Resend API error: ${error.message} (${error.name})`);
      }

      if (!data?.id) {
        throw new Error('No valid response data received from Resend');
      }

      return this.formatTrackingInfo(data.id, 'delivered', {
        provider: 'resend',
        raw: data,
      });
    });
  }

  validateConfig(): Promise<boolean> {
    if (!this.client || !this.config.apiKey) {
      this.logger.error('Resend client or API key missing');
      return Promise.resolve(false);
    }
    return Promise.resolve(true);
  }

  upsertTemplate(
    template: Omit<IEmailTemplate, 'createdAt' | 'updatedAt'>,
  ): Promise<IEmailTemplate> {
    this.logger.warn('Template management is not supported by Resend');
    return Promise.resolve({
      ...template,
      createdAt: moment.utc().toDate(),
      updatedAt: moment.utc().toDate(),
      provider: EmailProvider.RESEND,
    });
  }
}
