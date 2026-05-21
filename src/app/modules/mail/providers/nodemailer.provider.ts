import * as moment from 'moment';
import { createTransport, Transporter } from 'nodemailer';
import {
  IMailOptions,
  IEmailTrackingInfo,
  IEmailTemplate,
  IEmailProviderConfig,
  EmailProvider,
  IEmailRecipient,
} from '../interfaces/mail.interface';
import { BaseMailProvider } from './base-mail.provider';

export class NodemailerProvider extends BaseMailProvider {
  private readonly transport: Transporter;
  private readonly verifiedDomain = 'alerts.bridgepay.com.ng';

  constructor(config: IEmailProviderConfig) {
    super(config);

    if (!config.apiKey) {
      throw new Error('Resend API key is required for SMTP fallback');
    }

    this.transport = createTransport({
      host: 'smtp.resend.com',
      port: 465,
      secure: true,
      auth: {
        user: 'resend',
        pass: config.apiKey,
      },
      tls: { rejectUnauthorized: false },
      pool: true,
      maxConnections: 5,
      maxMessages: 100,
    });
  }

  async sendMail(options: IMailOptions): Promise<IEmailTrackingInfo> {
    this.validateMailOptions(options);

    return this.withRetry(async () => {
      const fromName =
        typeof options.from === 'string' ? 'BridgePay' : options.from;

      const toAddresses = Array.isArray(options.to)
        ? options.to
            .map((r) =>
              typeof r === 'string'
                ? r
                : (r as unknown as IEmailRecipient).email,
            )
            .join(',')
        : typeof options.to === 'string'
          ? options.to
          : (options.to as unknown as IEmailRecipient).email;

      const info = (await this.transport.sendMail({
        from: `${fromName} <alerts@${this.verifiedDomain}>`,
        to: toAddresses,
        subject: options.subject,
        text: options.text ?? 'No text content provided',
        ...(options.html && { html: options.html }),
        ...(options.cc?.length && { cc: options.cc }),
        ...(options.bcc?.length && { bcc: options.bcc }),
        ...(options.replyTo && { replyTo: options.replyTo }),
        ...(options.attachments?.length && {
          attachments: options.attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
            cid: a.cid,
          })),
        }),
      })) as { messageId: string };

      if (!info) {
        throw new Error('No response received from mail server');
      }

      return this.formatTrackingInfo(info.messageId, 'delivered', {
        provider: 'nodemailer',
        raw: info,
      });
    });
  }

  async validateConfig(): Promise<boolean> {
    try {
      await this.transport.verify();
      return true;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error('Nodemailer config validation failed:', msg);
      return false;
    }
  }

  upsertTemplate(
    template: Omit<IEmailTemplate, 'createdAt' | 'updatedAt'>,
  ): Promise<IEmailTemplate> {
    this.logger.warn('Template management is not supported by Nodemailer');
    return Promise.resolve({
      ...template,
      createdAt: moment.utc().toDate(),
      updatedAt: moment.utc().toDate(),
      provider: EmailProvider.NODEMAILER,
    });
  }
}
