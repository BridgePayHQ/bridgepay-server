import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from './mail.service';

export interface MarketingEmailOptions {
  heading: string;
  body: string;
  ctaText?: string;
  ctaUrl?: string;
}

@Injectable()
export class MarketingMailService {
  private readonly logger = new Logger(MarketingMailService.name);

  constructor(
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  private get fromAddress(): string {
    return this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng');
  }

  async sendMarketingEmail(
    to: string | string[],
    subject: string,
    options: MarketingEmailOptions,
  ): Promise<void> {
    const recipients = Array.isArray(to) ? to : [to];
    await this.mailService.sendMail({
      from: this.fromAddress,
      to: recipients,
      subject,
      html: this.buildMarketingHtml(options),
      text: this.buildMarketingText(options),
    });
    this.logger.log(`Marketing email "${subject}" sent to ${recipients.length} recipient(s)`);
  }

  private buildMarketingHtml({ heading, body, ctaText, ctaUrl }: MarketingEmailOptions): string {
    const ctaBlock =
      ctaText && ctaUrl
        ? `
        <div style="text-align:center;margin:32px 0;">
          <a href="${ctaUrl}"
             style="display:inline-block;background:#6c63ff;color:#fff;padding:14px 36px;
                    border-radius:6px;text-decoration:none;font-size:15px;font-weight:600;">
            ${ctaText}
          </a>
        </div>`
        : '';

    return `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/></head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f7;padding:40px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0"
             style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08);">
        <tr>
          <td style="background:#6c63ff;padding:32px 40px;">
            <h1 style="margin:0;color:#fff;font-size:24px;font-weight:700;">BridgePay</h1>
          </td>
        </tr>
        <tr>
          <td style="padding:40px;">
            <h2 style="margin:0 0 20px;color:#1a1a2e;font-size:22px;">${heading}</h2>
            <div style="color:#555;font-size:15px;line-height:1.8;">${body}</div>
            ${ctaBlock}
            <p style="margin:32px 0 0;color:#aaa;font-size:12px;border-top:1px solid #eee;padding-top:20px;">
              You're receiving this because you have a BridgePay account.
              To manage your email preferences, visit your notification settings.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 40px;border-top:1px solid #eee;">
            <p style="margin:0;color:#aaa;font-size:12px;">&#169; ${new Date().getFullYear()} BridgePay &middot; Lagos, Nigeria</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`.trim();
  }

  private buildMarketingText({ heading, body, ctaText, ctaUrl }: MarketingEmailOptions): string {
    const lines = [heading, '', body, ''];
    if (ctaText && ctaUrl) {
      lines.push(`${ctaText}: ${ctaUrl}`, '');
    }
    lines.push(
      '---',
      "You're receiving this because you have a BridgePay account.",
      'To manage your email preferences, visit your notification settings.',
    );
    return lines.join('\n');
  }
}
