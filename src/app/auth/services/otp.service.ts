import * as moment from 'moment';
import { randomInt } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from '../../modules/mail/mail.service';

/**
 * Handles OTP generation, expiry calculation, and email delivery.
 * Stateless — callers are responsible for persisting OTP values.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly DIGITS = 6;
  private readonly EXPIRY_MINUTES = 10;

  constructor(
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  /** Generate a 6-digit OTP. Returns a fixed value in dev/staging for easy testing. */
  generate(): string {
    const env = this.configService.get<string>('NODE_ENV');
    if (env === 'development' || env === 'staging') {
      return '123456';
    }
    return randomInt(100_000, 1_000_000).toString();
  }

  /** Returns the timestamp at which a newly generated OTP expires. */
  expiresAt(): Date {
    return new Date(Date.now() + this.EXPIRY_MINUTES * 60 * 1_000);
  }

  /** True if the given expiry timestamp has passed. */
  isExpired(expiresAt: Date): boolean {
    return Date.now() > expiresAt.getTime();
  }

  /**
   * Send an email verification OTP.
   * Awaits delivery so the caller can handle send failures.
   */
  async sendEmailVerification(
    email: string,
    otp: string,
    metadata?: { isNewIp?: boolean; ipAddress?: string },
  ): Promise<void> {
    const env = this.configService.get<string>('NODE_ENV');
    if (env === 'development' || env === 'staging') {
      this.logger.log(`[${env?.toUpperCase()}] Skipping email send for ${email}`);
      return;
    }

    const senderName =
      this.configService.get<string>('RESEND_SENDER_NAME') ?? 'BridgePay';
    const senderEmail =
      this.configService.get<string>('RESEND_SENDER_EMAIL') ??
      'alerts@alerts.bridgepay.com.ng';

    await this.mailService.sendMail({
      from: `${senderName} <${senderEmail}>`,
      to: email,
      subject: metadata?.isNewIp
        ? 'Security Alert: New Login — BridgePay'
        : 'Verify Your Email — BridgePay',
      html: this.buildEmailVerificationHtml(otp, metadata),
      text: this.buildEmailVerificationText(otp, metadata),
    });

    this.logger.log(`Email verification OTP sent to ${email}`);
  }

  // ─── Email templates ────────────────────────────────────────────────────────

  private buildEmailVerificationHtml(
    otp: string,
    metadata?: { isNewIp?: boolean; ipAddress?: string },
  ): string {
    const securityWarning = metadata?.isNewIp
      ? `
          <div style="background-color:#fff5f5;border:1px dashed #ff8888;border-radius:8px;padding:16px;margin-bottom:24px;">
            <p style="margin:0;font-size:13.5px;color:#c02626;line-height:1.6;font-weight:500;">
              🛑&nbsp; <strong>CRITICAL SECURITY NOTICE:</strong> We detected a login attempt to your BridgePay account from a new device, location, or IP address (<strong style="font-family:monospace;">${metadata.ipAddress}</strong>). If this wasn't you, change your password immediately to protect your funds.
            </p>
          </div>
        `
      : '';

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Security Verification: Verify Your Email</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Rethink+Sans:ital,wght@0,400..800;1,400..800&display=swap" rel="stylesheet">
  <style>
    body, table, td, p, a, li, h1, h2, h3, h4, h5, h6, div, span, strong {
      font-family: 'Rethink Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:'Rethink Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:40px 0;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table width="100%" max-width="580" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Top Brand Accent -->
          <tr>
            <td style="background-color:#6c63ff;height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          
          <!-- Header (Brand & Title) -->
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:11px;color:#6c63ff;font-weight:700;text-transform:uppercase;letter-spacing:1px;line-height:1;">🔐 Security Verification</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Message Body -->
          <tr>
            <td style="padding:16px 40px 24px 40px;">
              <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;font-weight:700;">Verify your email address</h2>
              
              ${securityWarning}
              
              <p style="margin:0 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                Enter the code below to complete your verification process. This code is private and expires in <strong style="color:#1a1a2e;">${this.EXPIRY_MINUTES} minutes</strong>.
              </p>

              <!-- Premium OTP Box -->
              <div style="text-align:center;margin:32px 0;">
                <div style="display:inline-block;padding:18px 44px;background-color:#f5f3ff;border:1px dashed #d1c4e9;border-radius:12px;">
                  <span style="font-size:38px;font-weight:800;letter-spacing:10px;padding-left:10px;color:#6c63ff;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,monospace;">
                    ${otp}
                  </span>
                </div>
              </div>

              <div style="background-color:#f9f9fb;border-radius:8px;padding:16px;margin-bottom:24px;border:1px solid #f0f0f4;">
                <p style="margin:0;font-size:13px;color:#88889d;line-height:1.6;">
                  ⚠️&nbsp; <strong>Important Security Reminder:</strong> Never share this code with anyone. BridgePay support will never ask for your verification code, password, or transaction PIN.
                </p>
              </div>

              <p style="margin:0;font-size:13px;color:#a3a3bb;line-height:1.5;">
                If you did not request this code, you can safely ignore this email.
              </p>

              <!-- Domain-Bound Codes for iOS/Android AutoFill -->
              <div style="display:none;font-size:0;color:transparent;line-height:0;mso-hide:all;">
                @bridgepay.com.ng #${otp}
                @app.bridgepay.com.ng #${otp}
                @vault.bridgepay.com.ng #${otp}                
              </div>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px;background-color:#f9f9fb;border-top:1px solid #eef0f3;text-align:center;">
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
      </td>
    </tr>
  </table>
</body>
</html>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();
  }

  private buildEmailVerificationText(
    otp: string,
    metadata?: { isNewIp?: boolean; ipAddress?: string },
  ): string {
    const lines = [
      metadata?.isNewIp ? 'SECURITY ALERT: New Login Detected' : 'BridgePay — Email Verification',
      '',
      metadata?.isNewIp ? `We detected a login attempt from a new device/location (IP: ${metadata.ipAddress}).` : '',
      metadata?.isNewIp ? 'If this wasn\'t you, secure your account immediately.' : '',
      metadata?.isNewIp ? '' : '',
      `Your verification code is: ${otp}`,
      '',
      `This code expires in ${this.EXPIRY_MINUTES} minutes.`,
      '',
      'Never share this code with anyone, including BridgePay support.',
      'If you did not request this, you can safely ignore this email.',
      '',
      `@bridgepay.com.ng #${otp}`,
      `@app.bridgepay.com.ng #${otp}`,
      `@vault.bridgepay.com.ng #${otp}`
    ];
    return lines.filter(line => line !== null).join('\n');
  }
}
