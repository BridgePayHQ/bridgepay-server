import * as moment from 'moment';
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
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Rethink+Sans:ital,wght@0,400..800;1,400..800&display=swap" rel="stylesheet">
  <style>
    body, table, td, p, a, li, h1, h2, h3, h4, h5, h6, div, span, strong {
      font-family: 'Rethink Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:'Rethink Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f7;padding:40px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0"
             style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
        <tr>
          <td style="background:#6c63ff;padding:32px 40px;">
            <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
              <tr>
                <td style="vertical-align:middle;padding-right:12px;">
                  <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:28px;width:auto;display:block;filter:brightness(0) invert(1);" />
                </td>
                <td style="vertical-align:middle;">
                  <h1 style="margin:0;color:#fff;font-size:24px;font-weight:800;letter-spacing:-0.5px;line-height:28px;">BridgePay</h1>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:40px;">
            <h2 style="margin:0 0 20px;color:#1a1a2e;font-size:22px;font-weight:700;">${heading}</h2>
            <div style="color:#4f4f66;font-size:15px;line-height:1.8;">${body}</div>
            ${ctaBlock}
            <p style="margin:32px 0 0;color:#88889d;font-size:12px;border-top:1px solid #f0f0f5;padding-top:20px;">
              You're receiving this because you have a BridgePay account.
              To manage your email preferences, visit your notification settings.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 40px;background-color:#f9f9fb;border-top:1px solid #eef0f3;">
            <p style="margin:0 0 12px 0;font-size:12px;color:#88889d;line-height:1.8;">
              &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:#6c63ff;text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
              &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:#6c63ff;text-decoration:none;font-weight:500;">+234 913 382 0885</a>
            </p>
            <p style="margin:16px 0 0 0;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
            </p>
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
