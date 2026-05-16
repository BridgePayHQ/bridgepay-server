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
          <div style="background:#fff3cd;border:1px solid #ffeeba;padding:16px;border-radius:8px;margin-bottom:24px;">
            <p style="margin:0;color:#856404;font-size:14px;line-height:1.6;">
              <strong>Security Note:</strong> We detected a login attempt from a new device or location (IP: ${metadata.ipAddress}). 
              If this wasn't you, ignore this email and secure your account immediately.
            </p>
          </div>
        `
      : '';
    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Verify Your Email</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f7;padding:40px 0;">
    <tr>
      <td align="center">
        <table width="560" cellpadding="0" cellspacing="0"
               style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08);">

          <!-- Header -->
          <tr>
            <td style="background:#6c63ff;padding:32px 40px;">
              <h1 style="margin:0;color:#fff;font-size:24px;font-weight:700;">BridgePay</h1>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:40px;">
              <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;">Verify your email address</h2>
              ${securityWarning}
              <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6;">
                Enter the code below to complete your BridgePay registration.
                This code expires in <strong>${this.EXPIRY_MINUTES} minutes</strong>.
              </p>

              <!-- OTP box -->
              <div style="text-align:center;margin:0 0 32px;">
                <span style="display:inline-block;padding:16px 40px;background:#f0eeff;border-radius:8px;
                             font-size:40px;font-weight:800;letter-spacing:10px;color:#6c63ff;">
                  ${otp}
                </span>
              </div>

              <p style="margin:0;color:#888;font-size:13px;line-height:1.6;">
                If you did not create a BridgePay account, you can safely ignore this email.
                Never share this code with anyone, including BridgePay support.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px;border-top:1px solid #eee;">
              <p style="margin:0;color:#aaa;font-size:12px;">
                © ${new Date().getFullYear()} BridgePay · Lagos, Nigeria
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();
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
    ];
    return lines.filter(line => line !== null).join('\n');
  }
}
