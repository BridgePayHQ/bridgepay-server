import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MailService } from '../../modules/mail/mail.service';
import { Notification, NotificationActivityType } from '../schemas/notification.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';

@Injectable()
export class NotificationMailService {
  private readonly logger = new Logger(NotificationMailService.name);

  constructor(
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  private get fromAddress(): string {
    return this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng');
  }

  async handleNotificationEmail(notification: Notification) {
    const user = await this.userModel.findById(notification.receiver_id);
    if (!user?.email) {
      this.logger.warn(
        `Cannot send email for notification: User ${notification.receiver_id} not found or has no email.`,
      );
      return;
    }

    switch (notification.activity_type) {
      case NotificationActivityType.CREDIT:
        await this.sendCreditAlert(user, notification);
        break;
      case NotificationActivityType.TRANSFER:
        await this.sendTransferAlert(user, notification);
        break;
      case NotificationActivityType.SECURITY:
        await this.sendSecurityConfirmationEmail(user, notification);
        break;
      case NotificationActivityType.ACCOUNT:
        if (notification.title === 'Welcome to BridgePay!') {
          await this.sendWelcomeEmail(user, notification);
        } else {
          await this.sendProfileUpdateEmail(user, notification);
        }
        break;
      default:
        // SYSTEM and KYC notifications are not emailed
        break;
    }
  }

  // ── Transaction alerts (existing) ────────────────────────────────────────────

  private async sendCreditAlert(user: UserDocument, notification: Notification) {
    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: `Credit Alert: ${notification.title}`,
      html: this.buildTransactionHtml(user, notification, '#4caf50'),
      text: `${notification.title}\n\n${notification.message}`,
    });
  }

  private async sendTransferAlert(user: UserDocument, notification: Notification) {
    if (notification.title.toLowerCase().includes('successful')) {
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: user.email,
        subject: `Debit Alert: ${notification.title}`,
        html: this.buildTransactionHtml(user, notification, '#f44336'),
        text: `${notification.title}\n\n${notification.message}`,
      });
    }
  }

  // ── Registration / Welcome email ─────────────────────────────────────────────

  private async sendWelcomeEmail(user: UserDocument, notification: Notification) {
    const meta = (notification.metadata ?? {}) as Record<string, string | null>;
    const accountNumber = meta.account_number ?? null;
    const bank = meta.bank ?? 'Safe Haven MFB';

    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: 'Welcome to BridgePay — Your Account is Ready',
      html: this.buildWelcomeHtml(user.firstname, accountNumber, bank),
      text: this.buildWelcomeText(user.firstname, accountNumber, bank),
    });
  }

  // ── Settings & profile update confirmations ──────────────────────────────────

  private async sendProfileUpdateEmail(user: UserDocument, notification: Notification) {
    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: `BridgePay — ${notification.title}`,
      html: this.buildProfileUpdateHtml(user.firstname, notification.title, notification.message),
      text: this.buildProfileUpdateText(user.firstname, notification.title, notification.message),
    });
  }

  private async sendSecurityConfirmationEmail(user: UserDocument, notification: Notification) {
    const meta = (notification.metadata ?? {}) as Record<string, unknown>;
    const loginType = meta.login_type as 'trusted' | 'new_ip' | undefined;
    const ipAddress = meta.ip_address as string | null | undefined;

    if (loginType === 'trusted') {
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: user.email,
        subject: 'BridgePay — Successful Login',
        html: this.buildLoginSuccessHtml(user.firstname),
        text: this.buildLoginSuccessText(user.firstname),
      });
    } else if (loginType === 'new_ip') {
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: user.email,
        subject: 'BridgePay — New Login Detected',
        html: this.buildNewLoginWarningHtml(user.firstname, ipAddress ?? null),
        text: this.buildNewLoginWarningText(user.firstname, ipAddress ?? null),
      });
    } else {
      // All other SECURITY notifications (password change, reset, etc.)
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: user.email,
        subject: `BridgePay Security — ${notification.title}`,
        html: this.buildSecurityConfirmationHtml(user.firstname, notification.title, notification.message),
        text: this.buildSecurityConfirmationText(user.firstname, notification.title, notification.message),
      });
    }
  }

  // ── HTML template builders ───────────────────────────────────────────────────

  private buildWelcomeHtml(
    firstname: string,
    accountNumber: string | null,
    bank: string,
  ): string {
    const accountBlock = accountNumber
      ? `
        <div style="background:#f0eeff;border:1px solid #d9d5ff;border-radius:8px;padding:20px;margin:24px 0;text-align:center;">
          <p style="margin:0 0 4px;color:#888;font-size:12px;text-transform:uppercase;letter-spacing:1px;">Your Virtual Account Number</p>
          <p style="margin:0;font-size:28px;font-weight:800;letter-spacing:4px;color:#6c63ff;">${accountNumber}</p>
          <p style="margin:4px 0 0;color:#888;font-size:13px;">${bank}</p>
        </div>
        <p style="margin:0 0 24px;color:#555;font-size:14px;line-height:1.6;">
          Use this account number to receive money from any bank in Nigeria.
          Funds credited to this account will appear instantly in your BridgePay wallet.
        </p>`
      : `<p style="margin:0 0 24px;color:#555;font-size:14px;line-height:1.6;">
          Your wallet is set up and ready to use.
        </p>`;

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
            <h2 style="margin:0 0 8px;color:#1a1a2e;font-size:22px;">Welcome, ${firstname}!</h2>
            <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6;">
              Your BridgePay account is verified and ready. Here's everything you need to get started.
            </p>
            ${accountBlock}
            <table width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0;">
              <tr>
                <td style="padding:16px;background:#f9f9f9;border-radius:8px;">
                  <p style="margin:0 0 12px;color:#1a1a2e;font-size:14px;font-weight:600;">What you can do with BridgePay:</p>
                  <p style="margin:0 0 8px;color:#555;font-size:14px;">&#x2705;&nbsp; Send money to any bank account in Nigeria</p>
                  <p style="margin:0 0 8px;color:#555;font-size:14px;">&#x2705;&nbsp; Transfer instantly to other BridgePay users</p>
                  <p style="margin:0 0 8px;color:#555;font-size:14px;">&#x2705;&nbsp; Track all your transactions in real-time</p>
                  <p style="margin:0;color:#555;font-size:14px;">&#x2705;&nbsp; Secure your account with a transaction PIN</p>
                </td>
              </tr>
            </table>
            <p style="margin:0;color:#aaa;font-size:13px;line-height:1.6;">
              Never share your password or PIN with anyone, including BridgePay support.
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

  private buildWelcomeText(
    firstname: string,
    accountNumber: string | null,
    bank: string,
  ): string {
    const lines = [
      `Welcome to BridgePay, ${firstname}!`,
      '',
      'Your account is verified and ready.',
      '',
    ];
    if (accountNumber) {
      lines.push(
        `Your virtual account number: ${accountNumber} (${bank})`,
        'Fund this account from any bank to add money to your BridgePay wallet.',
        '',
      );
    }
    lines.push(
      'What you can do:',
      '- Send money to any bank in Nigeria',
      '- Transfer instantly to other BridgePay users',
      '- Track your transactions in real-time',
      '- Secure your account with a transaction PIN',
      '',
      'Never share your password or PIN with anyone.',
    );
    return lines.join('\n');
  }

  private buildProfileUpdateHtml(firstname: string, title: string, message: string): string {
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
            <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;">Account Update Confirmed</h2>
            <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6;">
              Hi ${firstname}, we're confirming a recent update to your BridgePay account.
            </p>
            <div style="background:#f0eeff;border-left:4px solid #6c63ff;padding:16px 20px;border-radius:0 8px 8px 0;margin-bottom:24px;">
              <p style="margin:0 0 6px;color:#6c63ff;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">${title}</p>
              <p style="margin:0;color:#333;font-size:14px;line-height:1.6;">${message}</p>
            </div>
            <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:14px 16px;">
              <p style="margin:0;color:#795548;font-size:13px;line-height:1.6;">
                &#x1F512; If you did not make this change, please contact our support team immediately.
              </p>
            </div>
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

  private buildProfileUpdateText(firstname: string, title: string, message: string): string {
    return [
      'BridgePay — Account Update Confirmed',
      '',
      `Hi ${firstname},`,
      '',
      title,
      message,
      '',
      'If you did not make this change, please contact our support team immediately.',
    ].join('\n');
  }

  private buildLoginSuccessHtml(firstname: string): string {
    const year = new Date().getFullYear();
    const time = new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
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
            <p style="margin:6px 0 0;color:rgba(255,255,255,.75);font-size:13px;">Login Confirmation</p>
          </td>
        </tr>
        <tr>
          <td style="padding:40px;">
            <p style="margin:0 0 8px;font-size:28px;">&#x2705;</p>
            <h2 style="margin:0 0 12px;color:#1a1a2e;font-size:22px;">Successful Login</h2>
            <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6;">
              Hi ${firstname}, you just logged in to your BridgePay account.
            </p>
            <div style="background:#f0eeff;border-left:4px solid #6c63ff;padding:16px 20px;border-radius:0 8px 8px 0;margin-bottom:24px;">
              <p style="margin:0 0 4px;color:#6c63ff;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.8px;">Login Time</p>
              <p style="margin:0;color:#333;font-size:14px;">${time}</p>
            </div>
            <p style="margin:0;color:#888;font-size:13px;line-height:1.6;">
              If this wasn't you, change your password immediately and contact our support team.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 40px;border-top:1px solid #eee;">
            <p style="margin:0;color:#aaa;font-size:12px;">&#169; ${year} BridgePay &middot; Lagos, Nigeria</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`.trim();
  }

  private buildLoginSuccessText(firstname: string): string {
    const time = new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
    return [
      'BridgePay — Successful Login',
      '',
      `Hi ${firstname},`,
      '',
      'You just logged in to your BridgePay account.',
      `Login time: ${time}`,
      '',
      "If this wasn't you, change your password immediately and contact our support team.",
    ].join('\n');
  }

  private buildNewLoginWarningHtml(firstname: string, ipAddress: string | null): string {
    const year = new Date().getFullYear();
    const time = new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
    const ipBlock = ipAddress
      ? `<p style="margin:4px 0 0;color:#333;font-size:14px;">IP Address: <strong>${ipAddress}</strong></p>`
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
          <td style="background:#e65100;padding:32px 40px;">
            <h1 style="margin:0;color:#fff;font-size:24px;font-weight:700;">BridgePay</h1>
            <p style="margin:6px 0 0;color:rgba(255,255,255,.75);font-size:13px;">Security Alert</p>
          </td>
        </tr>
        <tr>
          <td style="padding:40px;">
            <p style="margin:0 0 8px;font-size:28px;">&#x26A0;&#xFE0F;</p>
            <h2 style="margin:0 0 12px;color:#1a1a2e;font-size:22px;">New Login Detected</h2>
            <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6;">
              Hi ${firstname}, we noticed a successful login to your BridgePay account from a
              <strong>new location or device</strong>.
            </p>
            <div style="background:#fff3e0;border-left:4px solid #e65100;padding:16px 20px;border-radius:0 8px 8px 0;margin-bottom:24px;">
              <p style="margin:0 0 4px;color:#e65100;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.8px;">Login Details</p>
              <p style="margin:0;color:#333;font-size:14px;">Time: ${time}</p>
              ${ipBlock}
            </div>
            <p style="margin:0 0 16px;color:#555;font-size:14px;line-height:1.6;">
              If this was you, no action is needed — this device is now trusted.
            </p>
            <div style="background:#ffebee;border:1px solid #ef9a9a;border-radius:8px;padding:14px 16px;">
              <p style="margin:0;color:#b71c1c;font-size:13px;line-height:1.6;font-weight:500;">
                &#x1F6D1; If this wasn't you, change your password immediately and contact our support team.
              </p>
            </div>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 40px;border-top:1px solid #eee;">
            <p style="margin:0;color:#aaa;font-size:12px;">&#169; ${year} BridgePay &middot; Lagos, Nigeria</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`.trim();
  }

  private buildNewLoginWarningText(firstname: string, ipAddress: string | null): string {
    const time = new Date().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
    return [
      'BridgePay — New Login Detected',
      '',
      `Hi ${firstname},`,
      '',
      'A new login to your BridgePay account was detected from a new location or device.',
      '',
      'Login Details:',
      `  Time: ${time}`,
      ...(ipAddress ? [`  IP Address: ${ipAddress}`] : []),
      '',
      'If this was you, no action is needed — this device is now trusted.',
      '',
      "If this wasn't you, change your password immediately and contact our support team.",
    ].join('\n');
  }

  private buildSecurityConfirmationHtml(firstname: string, title: string, message: string): string {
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
          <td style="background:#1a1a2e;padding:32px 40px;">
            <h1 style="margin:0;color:#fff;font-size:24px;font-weight:700;">BridgePay</h1>
            <p style="margin:6px 0 0;color:#aaa;font-size:13px;">Security Notification</p>
          </td>
        </tr>
        <tr>
          <td style="padding:40px;">
            <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;">Security Update</h2>
            <p style="margin:0 0 24px;color:#555;font-size:15px;line-height:1.6;">
              Hi ${firstname}, we detected a security change on your BridgePay account.
            </p>
            <div style="background:#f5f5f5;border-left:4px solid #1a1a2e;padding:16px 20px;border-radius:0 8px 8px 0;margin-bottom:24px;">
              <p style="margin:0 0 6px;color:#555;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">${title}</p>
              <p style="margin:0;color:#333;font-size:14px;line-height:1.6;">${message}</p>
            </div>
            <div style="background:#ffebee;border:1px solid #ef9a9a;border-radius:8px;padding:14px 16px;">
              <p style="margin:0;color:#b71c1c;font-size:13px;line-height:1.6;">
                &#x26A0;&#xFE0F; If you did not authorize this change, change your password immediately and contact our support team.
              </p>
            </div>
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

  private buildSecurityConfirmationText(firstname: string, title: string, message: string): string {
    return [
      'BridgePay — Security Notification',
      '',
      `Hi ${firstname},`,
      '',
      `SECURITY UPDATE: ${title}`,
      message,
      '',
      'If you did not authorize this change, change your password immediately and contact our support team.',
    ].join('\n');
  }

  private buildTransactionHtml(user: UserDocument, notification: Notification, color: string): string {
    return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <style>
    body { font-family: sans-serif; color: #333; line-height: 1.6; }
    .container { max-width: 600px; margin: 20px auto; border: 1px solid #eee; border-radius: 8px; overflow: hidden; }
    .header { background: ${color}; color: #fff; padding: 20px; text-align: center; }
    .content { padding: 30px; }
    .footer { background: #f9f9f9; padding: 15px; text-align: center; font-size: 12px; color: #999; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header"><h1>BridgePay</h1></div>
    <div class="content">
      <h2>Hi ${user.firstname},</h2>
      <p>${notification.message}</p>
      <div style="margin-top:30px;border-top:1px solid #eee;padding-top:20px;">
        <p><strong>Reference:</strong> ${notification.reference_id?.toString() ?? 'N/A'}</p>
        <p><strong>Date:</strong> ${new Date().toLocaleString()}</p>
      </div>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} BridgePay. All rights reserved.</p>
    </div>
  </div>
</body>
</html>`.trim();
  }
}
