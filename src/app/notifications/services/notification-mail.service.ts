import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MailService } from '../../modules/mail/mail.service';
import { Notification, NotificationActivityType } from '../schemas/notification.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Transaction, TransactionDocument } from '../../transactions/schemas/transaction.schema';

interface TransactionMetadata {
  sender_name?: string;
  sender_account_number?: string;
  sender_id?: string;
  recipient_name?: string;
  bank_name?: string;
  recipient_account_number?: string;
  session_id?: string;
}

@Injectable()
export class NotificationMailService {
  private readonly logger = new Logger(NotificationMailService.name);

  constructor(
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Transaction.name) private readonly transactionModel: Model<TransactionDocument>,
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

  private async getTransactionDetails(notification: Notification): Promise<TransactionDocument | null> {
    if (!notification.reference_id) return null;
    try {
      return await this.transactionModel.findById(notification.reference_id);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Error fetching transaction ${String(notification.reference_id)}: ${errMsg}`,
      );
      return null;
    }
  }

  private async sendCreditAlert(user: UserDocument, notification: Notification) {
    const tx = await this.getTransactionDetails(notification);
    const html = this.buildPremiumTransactionReceiptHtml(user, notification, tx, true);

    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: `BridgePay Credit Alert: ₦${tx ? (tx.amount / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 }) : ''} Received`,
      html,
      text: `${notification.title}\n\n${notification.message}`,
    });
  }

  private async sendTransferAlert(user: UserDocument, notification: Notification) {
    if (notification.title.toLowerCase().includes('successful')) {
      const tx = await this.getTransactionDetails(notification);
      const html = this.buildPremiumTransactionReceiptHtml(user, notification, tx, false);

      await this.mailService.sendMail({
        from: this.fromAddress,
        to: user.email,
        subject: `BridgePay Debit Alert: ₦${tx ? (tx.amount / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 }) : ''} Transferred`,
        html,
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
        html: this.buildLoginSuccessHtml(user.firstname, ipAddress ?? null),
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

  private buildLoginSuccessHtml(firstname: string, ipAddress: string | null): string {
    const brandColor = '#6c63ff'; // BridgePay Violet
    const greetingName = firstname.toUpperCase() || 'USER';

    const formattedDateTime = new Date().toLocaleString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Africa/Lagos',
    });

    const displayIp = ipAddress || '/';

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Successful Login</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:32px 0;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Purple Top Brand Bar -->
          <tr>
            <td style="background-color:${brandColor};height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          
          <!-- Header (Brand & Title) -->
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;margin-bottom:4px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;">Security Notification</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Greeting & Salutation -->
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <div style="font-size:32px;margin-bottom:16px;">&nbsp;&#x2705;</div>
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Dear ${greetingName},</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                We are writing to confirm that you have successfully logged in to your BridgePay account. Here are the access details for your verification:
              </p>
              
              <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">Security Audit Details:</div>
            </td>
          </tr>

          <!-- Audit Details -->
          <tr>
            <td style="padding:0 40px 24px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;width:35%;vertical-align:top;font-weight:500;">Activity:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;width:65%;font-weight:600;">Account Login</td>
                </tr>
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Time:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;">${formattedDateTime}</td>
                </tr>
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">IP Address:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-family:monospace;font-size:13px;font-weight:600;">${displayIp}</td>
                </tr>
                <tr>
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Status:</td>
                  <td style="padding:14px 0;font-size:14px;color:#10b981;text-align:right;font-weight:600;">Success · Session Active</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Outro Box -->
          <tr>
            <td style="padding:16px 40px 40px 40px;border-top:1px solid #f0f0f5;">
              <div style="background-color:#fffdf6;border:1px solid #ffeeba;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#856404;line-height:1.6;font-weight:500;">
                  &#x1F512;&nbsp;<strong>Safety Alert:</strong> If this login was not authorized by you, please secure your account immediately by changing your password, or contact our support desk to suspend active sessions.
                </p>
              </div>

              <p style="margin:0;font-size:14px;color:#4f4f66;line-height:1.5;">Best Regards!</p>
              <p style="margin:4px 0 0 0;font-size:14px;color:#1a1a2e;font-weight:700;">BridgePay Team</p>
              
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:${brandColor};text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Customer Care: +234 1 888 5688
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${new Date().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();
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
    const alertColor = '#e65100'; // Warning Orange
    const greetingName = firstname.toUpperCase() || 'USER';

    const formattedDateTime = new Date().toLocaleString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Africa/Lagos',
    });

    const displayIp = ipAddress || '/';

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Security Alert: New Device Login</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:32px 0;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Orange Top Brand Bar -->
          <tr>
            <td style="background-color:${alertColor};height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          
          <!-- Header (Brand & Title) -->
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;margin-bottom:4px;">BridgePay</div>
                    <div style="font-size:12px;color:#e65100;font-weight:700;text-transform:uppercase;letter-spacing:1px;">⚠️ Security Alert</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Greeting & Salutation -->
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <div style="font-size:32px;margin-bottom:16px;">&nbsp;⚠️</div>
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Dear ${greetingName},</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                We detected a successful login to your BridgePay account from a <strong>new device, location, or IP address</strong>. 
                If this was you, no action is required—the device has been added to your trusted connections list.
              </p>
              
              <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">Device Access Details:</div>
            </td>
          </tr>

          <!-- Device details -->
          <tr>
            <td style="padding:0 40px 24px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;width:35%;vertical-align:top;font-weight:500;">Connection Type:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;width:65%;font-weight:600;">New Device Login</td>
                </tr>
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Time:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;">${formattedDateTime}</td>
                </tr>
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">IP Address:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-family:monospace;font-size:13px;font-weight:600;">${displayIp}</td>
                </tr>
                <tr>
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Status:</td>
                  <td style="padding:14px 0;font-size:14px;color:#e65100;text-align:right;font-weight:600;">Review Needed</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Warning Box -->
          <tr>
            <td style="padding:16px 40px 40px 40px;border-top:1px solid #f0f0f5;">
              <div style="background-color:#ffebee;border:1px solid #ef9a9a;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#b71c1c;line-height:1.6;font-weight:500;">
                  🛑&nbsp;<strong>CRITICAL ALERT:</strong> If you did not authorize this login, change your password immediately to disconnect all other active devices, and contact our urgent response team at support@bridgepay.com.ng.
                </p>
              </div>

              <p style="margin:0;font-size:14px;color:#4f4f66;line-height:1.5;">Best Regards!</p>
              <p style="margin:4px 0 0 0;font-size:14px;color:#1a1a2e;font-weight:700;">BridgePay Team</p>
              
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:#6c63ff;text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Customer Care: +234 1 888 5688
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${new Date().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();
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

  private buildPremiumTransactionReceiptHtml(
    user: UserDocument,
    notification: Notification,
    tx: TransactionDocument | null,
    isCredit: boolean,
  ): string {
    const brandColor = '#6c63ff'; // BridgePay Violet
    const accentText = isCredit ? 'Credit Alert' : 'Debit Alert';

    const recipientFullName = `${user.firstname ?? ''} ${user.lastname ?? ''}`.trim().toUpperCase() || 'VALUED CUSTOMER';

    // Parse amount from Transaction (kobo to Naira) or fallback to Notification title/message
    let displayAmount = 'N/A';
    if (tx) {
      displayAmount = `NGN ${(tx.amount / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    } else {
      // Fallback: extract from title or message using regex
      const match = notification.message.match(/₦([0-9,.]+)/) || notification.message.match(/NGN\s*([0-9,.]+)/i);
      if (match) {
        displayAmount = `NGN ${match[1]}`;
      }
    }

    // Parse available balance from Transaction
    let displayBalance = 'N/A';
    if (tx && tx.balance !== null && tx.balance !== undefined) {
      displayBalance = `NGN ${(tx.balance / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    // Sender / Beneficiary details
    const counterpartyTitle = isCredit ? 'Sender' : 'Beneficiary';
    let counterpartyName = 'N/A';
    let counterpartySub = '';

    const meta = (tx?.meta ?? notification.metadata ?? {}) as TransactionMetadata;

    if (isCredit) {
      counterpartyName = meta.sender_name ?? 'BridgePay User';
      const senderAcc = meta.sender_account_number || meta.sender_id || '';
      if (senderAcc) {
        counterpartySub = `Bank Transfer | ${this.maskAccountNumber(senderAcc)}`;
      }
    } else {
      counterpartyName = meta.recipient_name ?? 'BridgePay Beneficiary';
      const bank = meta.bank_name || '';
      const acc = meta.recipient_account_number || '';
      if (bank && acc) {
        counterpartySub = `${bank} | ${this.maskAccountNumber(acc)}`;
      } else if (acc) {
        counterpartySub = `BridgePay Wallet | ${this.maskAccountNumber(acc)}`;
      }
    }

    // Date / Time formatted as hh:mm A, DD MMM, YYYY
    const txDate = tx?.created_at ? new Date(tx.created_at) : new Date();
    const formattedDateTime = txDate.toLocaleString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Africa/Lagos',
    });

    const txId = tx?.reference || notification.reference_id?.toString() || 'N/A';
    const remark = tx?.description || notification.message || 'N/A';
    const sessionId = meta.session_id || '/';

    // Build the responsive, beautiful HTML string
    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${accentText}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:32px 0;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Purple Top Brand Bar -->
          <tr>
            <td style="background-color:${brandColor};height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          
          <!-- Header (Brand & Title) -->
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;margin-bottom:4px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;">The Smarter Way to Pay</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Greeting & Salutation -->
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Dear ${recipientFullName},</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                You have successfully ${isCredit ? 'received' : 'sent'} a transfer of <strong style="color:#1a1a2e;">${displayAmount}</strong>. 
                ${displayBalance !== 'N/A' ? `Your available balance is now <strong style="color:#1a1a2e;">${displayBalance}</strong>.` : ''}
              </p>
              
              <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">Transaction Details:</div>
            </td>
          </tr>

          <!-- Receipt Grid Details -->
          <tr>
            <td style="padding:0 40px 24px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <!-- Row 1: Sender / Beneficiary -->
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;width:35%;vertical-align:top;font-weight:500;">${counterpartyTitle}:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;width:65%;font-weight:600;">
                    <div>${counterpartyName}</div>
                    ${counterpartySub ? `<div style="font-size:12px;color:#88889d;font-weight:400;margin-top:2px;">${counterpartySub}</div>` : ''}
                  </td>
                </tr>
                <!-- Row 2: Received / Sent Amount -->
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">${isCredit ? 'Received' : 'Sent'} Amount:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:700;font-size:15px;">${displayAmount}</td>
                </tr>
                <!-- Row 3: Date/Time -->
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Date/Time:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;">${formattedDateTime}</td>
                </tr>
                <!-- Row 4: Credit To / Debit From -->
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">${isCredit ? 'Credit To' : 'Debit From'}:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;">Wallet Balance</td>
                </tr>
                <!-- Row 5: Transaction ID -->
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Transaction ID:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-family:monospace;font-size:13px;font-weight:600;">${txId}</td>
                </tr>
                <!-- Row 6: Remark -->
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Remark:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;">${remark}</td>
                </tr>
                <!-- Row 7: Session ID -->
                <tr>
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Session ID:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-family:monospace;font-size:13px;font-weight:500;word-break:break-all;line-height:1.4;">${sessionId}</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Outro / Sign-off -->
          <tr>
            <td style="padding:16px 40px 40px 40px;border-top:1px solid #f0f0f5;">
              <p style="margin:0;font-size:14px;color:#4f4f66;line-height:1.5;">Best Regards!</p>
              <p style="margin:4px 0 0 0;font-size:14px;color:#1a1a2e;font-weight:700;">BridgePay Team</p>
              
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:${brandColor};text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Customer Care: +234 1 888 5688
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${new Date().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
    `.trim();
  }

  private maskAccountNumber(acc: string): string {
    const str = String(acc).trim();
    if (str.length <= 4) return str;
    return `${str.slice(0, 3)}*****${str.slice(-3)}`;
  }
}
