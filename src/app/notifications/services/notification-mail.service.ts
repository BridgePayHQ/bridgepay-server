import * as moment from 'moment';
import { formatKobo } from '@common/utils/money.util';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MailService } from '../../modules/mail/mail.service';
import { Notification, NotificationActivityType } from '../schemas/notification.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Assistant, AssistantDocument } from '../../assistants/schemas/assistant.schema';
import { Transaction, TransactionDocument, TransactionType } from '../../transactions/schemas/transaction.schema';

/**
 * Transactions that never get an email: airtime, data, electricity, cable TV
 * and other bills. Their notice arrives in the app and as a push only; emails
 * are for money moving in and out by transfer.
 */
export const NO_EMAIL_TRANSACTION_TYPES: string[] = [TransactionType.BILL_PAYMENT];
import { TransactionStatus } from '@common/schemas/status.schema';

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
    @InjectModel(Assistant.name) private readonly assistantModel: Model<AssistantDocument>,
    @InjectModel(Transaction.name) private readonly transactionModel: Model<TransactionDocument>,
  ) {}

  private get fromAddress(): string {
    return this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng');
  }

  async handleNotificationEmail(notification: Notification, receiverType: 'user' | 'assistant' = 'user') {
    // Resolve recipient from the correct collection
    const recipient = receiverType === 'assistant'
      ? await this.assistantModel.findById(notification.receiver_id).select('email firstname lastname')
      : await this.userModel.findById(notification.receiver_id);

    if (!recipient?.email) {
      this.logger.warn(
        `Cannot send email for notification: ${receiverType} ${notification.receiver_id} not found or has no email.`,
      );
      return;
    }

    if (receiverType === 'assistant') {
      await this.handleAssistantNotificationEmail(
        recipient as AssistantDocument,
        notification,
      );
      return;
    }

    // User email handling (unchanged)
    const user = recipient as UserDocument;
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

  private async handleAssistantNotificationEmail(assistant: AssistantDocument, notification: Notification) {
    const firstname = assistant.firstname ?? 'Assistant';

    switch (notification.activity_type) {
      case NotificationActivityType.SECURITY:
        await this.sendAssistantSecurityEmail(assistant, notification);
        break;
      case NotificationActivityType.CREDIT:
        await this.mailService.sendMail({
          from: this.fromAddress,
          to: assistant.email,
          subject: `BridgePay — ${notification.title}`,
          html: this.buildProfileUpdateHtml(firstname, notification.title, notification.message),
          text: this.buildProfileUpdateText(firstname, notification.title, notification.message),
        });
        break;
      case NotificationActivityType.ACCOUNT:
        await this.mailService.sendMail({
          from: this.fromAddress,
          to: assistant.email,
          subject: `BridgePay — ${notification.title}`,
          html: this.buildProfileUpdateHtml(firstname, notification.title, notification.message),
          text: this.buildProfileUpdateText(firstname, notification.title, notification.message),
        });
        break;
      default:
        // SYSTEM, KYC, TRANSFER not emailed for assistants
        break;
    }
  }

  private async sendAssistantSecurityEmail(assistant: AssistantDocument, notification: Notification) {
    const meta = (notification.metadata ?? {}) as Record<string, unknown>;
    const loginType = meta.login_type as 'trusted' | 'new_ip' | undefined;
    const ipAddress = meta.ip_address as string | null | undefined;
    const firstname = assistant.firstname ?? 'Assistant';

    if (loginType === 'trusted') {
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: assistant.email,
        subject: 'BridgePay — Successful Login',
        html: this.buildLoginSuccessHtml(firstname, ipAddress ?? null),
        text: this.buildLoginSuccessText(firstname),
      });
    } else if (loginType === 'new_ip') {
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: assistant.email,
        subject: 'BridgePay — New Login Detected',
        html: this.buildNewLoginWarningHtml(firstname, ipAddress ?? null),
        text: this.buildNewLoginWarningText(firstname, ipAddress ?? null),
      });
    } else {
      await this.mailService.sendMail({
        from: this.fromAddress,
        to: assistant.email,
        subject: `BridgePay Security — ${notification.title}`,
        html: this.buildSecurityConfirmationHtml(firstname, notification.title, notification.message),
        text: this.buildSecurityConfirmationText(firstname, notification.title, notification.message),
      });
    }
  }

  async sendAssistantWelcomeEmail(
    email: string,
    firstname: string,
    accountNumber: string | null,
    bank: string,
  ): Promise<void> {
    await this.mailService.sendMail({
      from: this.fromAddress,
      to: email,
      subject: 'Welcome to BridgePay — Your Assistant Account is Ready',
      html: this.buildAssistantWelcomeHtml(firstname, accountNumber, bank),
      text: this.buildAssistantWelcomeText(firstname, accountNumber, bank),
    });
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
    // Payment request events (e.g. refunds) have their own branded template
    if (notification.reference_type === 'payment_request') {
      await this.sendPaymentRequestNotificationEmail(user, notification);
      return;
    }

    const tx = await this.getTransactionDetails(notification);
    if (tx && NO_EMAIL_TRANSACTION_TYPES.includes(tx.type)) {
      this.logger.debug(`Credit email skipped for ${tx.type} ${String(tx._id)}`);
      return;
    }
    const html = this.buildPremiumTransactionReceiptHtml(user, notification, tx, true);

    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: `BridgePay Credit Alert: ₦${tx ? formatKobo(tx.amount) : ''} Received`,
      html,
      text: `${notification.title}\n\n${notification.message}`,
    });
  }

  private async sendTransferAlert(user: UserDocument, notification: Notification) {
    // Payment request events have their own branded template
    if (notification.reference_type === 'payment_request') {
      await this.sendPaymentRequestNotificationEmail(user, notification);
      return;
    }

    const tx = await this.getTransactionDetails(notification);

    // Only email a receipt for completed transfers. Failed and expired transfers
    // are delivered in-app and via push only — sending a debit receipt for a
    // failed transaction reads as a false success confirmation to the user.
    if (!tx || tx.status !== TransactionStatus.COMPLETED) {
      this.logger.debug(
        `Transfer email suppressed — status=${tx?.status ?? 'no_tx'}, title="${notification.title}", receiver=${notification.receiver_id}`,
      );
      return;
    }
    if (NO_EMAIL_TRANSACTION_TYPES.includes(tx.type)) {
      this.logger.debug(`Debit email skipped for ${tx.type} ${String(tx._id)}`);
      return;
    }

    const html = this.buildPremiumTransactionReceiptHtml(user, notification, tx, false);

    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: `BridgePay Debit Alert: ₦${formatKobo(tx.amount)} Transferred`,
      html,
      text: `${notification.title}\n\n${notification.message}`,
    });
  }

  private async sendPaymentRequestNotificationEmail(user: UserDocument, notification: Notification) {
    const html = this.buildPaymentRequestNotificationHtml(user, notification);

    await this.mailService.sendMail({
      from: this.fromAddress,
      to: user.email,
      subject: `BridgePay — ${notification.title}`,
      html,
      text: `${notification.title}\n\n${notification.message}`,
    });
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

  private buildAssistantWelcomeHtml(
    firstname: string,
    accountNumber: string | null,
    bank: string,
  ): string {
    const brandColor = '#6c63ff';
    const greetingName = firstname.toUpperCase() || 'ASSISTANT';

    const accountBlock = accountNumber
      ? `
        <div style="background-color:#f8f7ff;border:1.5px dashed #d9d5ff;border-radius:10px;padding:24px;margin:28px 0;text-align:center;">
          <div style="font-size:11px;color:#88889d;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Your Virtual Account Number</div>
          <div style="font-size:32px;font-weight:800;letter-spacing:3px;color:#6c63ff;margin-bottom:6px;font-family:monospace;">${accountNumber}</div>
          <div style="font-size:13px;color:#4f4f66;font-weight:700;">${bank}</div>
          <div style="font-size:12px;color:#88889d;margin-top:14px;font-weight:500;">
            Use this account to receive payouts for completed payment requests.
          </div>
        </div>`
      : `
        <div style="background-color:#f8f7ff;border:1px solid #eef0f3;border-radius:10px;padding:20px;margin:28px 0;text-align:center;font-size:14px;color:#4f4f66;font-weight:500;">
          Your BridgePay assistant account is active and ready for assignments!
        </div>`;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to BridgePay</title>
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
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:32px 0;">
    <tr>
      <td align="center">
        <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <tr>
            <td style="background-color:${brandColor};height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;line-height:1;">Assistant Onboarding</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <div style="font-size:32px;margin-bottom:16px;">🎉</div>
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Welcome, ${greetingName}!</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                Your BridgePay Payment Assistant account has been verified and activated. You're now part of the team that makes seamless payments possible for our users.
              </p>

              ${accountBlock}

              <div style="background-color:#f9f9fb;border-radius:10px;padding:24px;border:1px solid #eef0f3;">
                <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">What you can do now:</div>
                <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;color:#4f4f66;line-height:1.8;">
                  <tr>
                    <td style="padding:4px 0;">📋&nbsp;&nbsp;Receive and handle payment requests from users</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">✅&nbsp;&nbsp;Confirm completed requests and mark them fulfilled</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">📊&nbsp;&nbsp;Track your assignment history and earnings</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">🔒&nbsp;&nbsp;Secure your account with a strong password</td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 40px 40px 40px;text-align:center;">
              <a href="https://assistant.bridgepay.com.ng" style="display:inline-block;background-color:${brandColor};color:#ffffff;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;box-shadow:0 4px 10px rgba(108,99,255,0.2);">
                Go to Assistant Dashboard
              </a>
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;text-align:left;">
                <p style="margin:0;font-size:13px;color:#88889d;line-height:1.6;">
                  🔒&nbsp;<strong>Safety Notice:</strong> Never share your password or OTP with anyone, including BridgePay support. We will never ask for them.
                </p>
                <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:${brandColor};text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Support (Calls &amp; WhatsApp): <a href="https://wa.me/2349133820885" style="color:${brandColor};text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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

  private buildAssistantWelcomeText(
    firstname: string,
    accountNumber: string | null,
    bank: string,
  ): string {
    const lines = [
      `Welcome to BridgePay, ${firstname}!`,
      '',
      'Your Payment Assistant account is verified and active.',
      '',
    ];
    if (accountNumber) {
      lines.push(
        `Your virtual account number: ${accountNumber} (${bank})`,
        'Payouts for completed requests will be sent to this account.',
        '',
      );
    }
    lines.push(
      'What you can do:',
      '- Receive and handle payment requests from users',
      '- Confirm completed requests and mark them fulfilled',
      '- Track your assignment history and earnings',
      '- Secure your account with a strong password',
      '',
      'Never share your password or OTP with anyone.',
    );
    return lines.join('\n');
  }

  private buildWelcomeHtml(
    firstname: string,
    accountNumber: string | null,
    bank: string,
  ): string {
    const brandColor = '#6c63ff'; // BridgePay Violet
    const greetingName = firstname.toUpperCase() || 'USER';

    const accountBlock = accountNumber
      ? `
        <div style="background-color:#f8f7ff;border:1.5px dashed #d9d5ff;border-radius:10px;padding:24px;margin:28px 0;text-align:center;">
          <div style="font-size:11px;color:#88889d;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Your Virtual Account Number</div>
          <div style="font-size:32px;font-weight:800;letter-spacing:3px;color:#6c63ff;margin-bottom:6px;font-family:monospace;">${accountNumber}</div>
          <div style="font-size:13px;color:#4f4f66;font-weight:700;">${bank}</div>
          <div style="font-size:12px;color:#88889d;margin-top:14px;font-weight:500;">
            Fund this account from any bank in Nigeria to top up your wallet instantly!
          </div>
        </div>`
      : `
        <div style="background-color:#f8f7ff;border:1px solid #eef0f3;border-radius:10px;padding:20px;margin:28px 0;text-align:center;font-size:14px;color:#4f4f66;font-weight:500;">
          Your BridgePay wallet is set up and ready to make smart payments!
        </div>`;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to BridgePay</title>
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
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;line-height:1;">Welcome Onboard</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Greeting & Salutation -->
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <div style="font-size:32px;margin-bottom:16px;">🚀</div>
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Welcome, ${greetingName}!</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                Your BridgePay account is fully verified and ready to roll. We've compiled everything you need to start paying the smarter way.
              </p>
              
              ${accountBlock}

              <!-- Onboarding Checklist -->
              <div style="background-color:#f9f9fb;border-radius:10px;padding:24px;border:1px solid #eef0f3;">
                <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">What you can do now:</div>
                <table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;color:#4f4f66;line-height:1.8;">
                  <tr>
                    <td style="padding:4px 0;">⚡&nbsp;&nbsp;Send money to any bank account in Nigeria instantly</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">💸&nbsp;&nbsp;Transfer funds to any other BridgePay user completely free</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">📊&nbsp;&nbsp;Track and audit all transaction histories in real-time</td>
                  </tr>
                  <tr>
                    <td style="padding:4px 0;">🔒&nbsp;&nbsp;Secure wallet sweeps with your 4-digit transaction PIN</td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>

          <!-- CTA and Outro -->
          <tr>
            <td style="padding:24px 40px 40px 40px;text-align:center;">
              <a href="https://app.bridgepay.com.ng" style="display:inline-block;background-color:${brandColor};color:#ffffff;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;box-shadow:0 4px 10px rgba(108,99,255,0.2);">
                Access Your Dashboard
              </a>

              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;text-align:left;">
                <p style="margin:0;font-size:13px;color:#88889d;line-height:1.6;">
                  🔒&nbsp;<strong>Safety Notice:</strong> Never share your transaction PIN, OTP code, or password with anyone, including our support agents. We will never ask for them.
                </p>
                
                <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:${brandColor};text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:${brandColor};text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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
    const brandColor = '#6c63ff'; // BridgePay Violet
    const greetingName = firstname.toUpperCase() || 'USER';

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Account Update Confirmed</title>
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
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;line-height:1;">Account Modification</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Greeting & Salutation -->
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <div style="font-size:32px;margin-bottom:16px;">👤</div>
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Dear ${greetingName},</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                We are writing to confirm that a setting or profile details on your BridgePay account has been successfully modified.
              </p>
              
              <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">Audit Log Details:</div>
            </td>
          </tr>

          <!-- Profile details -->
          <tr>
            <td style="padding:0 40px 24px 40px;">
              <div style="background-color:#f8f7ff;border-left:4px solid #6c63ff;padding:20px;border-radius:0 10px 10px 0;border:1px solid #eef0f3;border-left-width:4px;">
                <div style="font-size:12px;color:#6c63ff;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:8px;">${title}</div>
                <div style="font-size:14px;color:#1a1a2e;line-height:1.6;font-weight:500;">${message}</div>
              </div>
            </td>
          </tr>

          <!-- Outro / Safety warning -->
          <tr>
            <td style="padding:16px 40px 40px 40px;border-top:1px solid #f0f0f5;">
              <div style="background-color:#fffdf6;border:1px solid #ffeeba;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#856404;line-height:1.6;font-weight:500;">
                  &#x1F512;&nbsp;<strong>Security Alert:</strong> If you did not make or authorize this setting update, please protect your funds immediately by changing your password or contacting our support team to suspend your wallet.
                </p>
              </div>

              <p style="margin:0;font-size:14px;color:#4f4f66;line-height:1.5;">Best Regards!</p>
              <p style="margin:4px 0 0 0;font-size:14px;color:#1a1a2e;font-weight:700;">BridgePay Team</p>
              
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:${brandColor};text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:${brandColor};text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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

    const formattedDateTime = moment.utc().toDate().toLocaleString('en-US', {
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
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;line-height:1;">Security Notification</div>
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
                      &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:${brandColor};text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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
    const time = moment.utc().toDate().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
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

    const formattedDateTime = moment.utc().toDate().toLocaleString('en-US', {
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
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:#e65100;font-weight:700;text-transform:uppercase;letter-spacing:1px;line-height:1;">⚠️ Security Alert</div>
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
                      &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:#6c63ff;text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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
    const time = moment.utc().toDate().toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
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
    const alertColor = '#e65100'; // Warning Orange
    const greetingName = firstname.toUpperCase() || 'USER';

    const formattedDateTime = moment.utc().toDate().toLocaleString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Africa/Lagos',
    });

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Security Update Notification</title>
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
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:${alertColor};font-weight:700;text-transform:uppercase;letter-spacing:1px;line-height:1;">🔒 Security Alert</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Greeting & Salutation -->
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <div style="font-size:32px;margin-bottom:16px;">🔒</div>
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Dear ${greetingName},</p>
              <p style="margin:12px 0 24px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                We are writing to notify you of a critical security setting update on your BridgePay account.
              </p>
              
              <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:16px;">Security Log Parameters:</div>
            </td>
          </tr>

          <!-- Details Table -->
          <tr>
            <td style="padding:0 40px 24px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:24px;">
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;width:35%;vertical-align:top;font-weight:500;">Activity:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;width:65%;font-weight:600;">Security Change</td>
                </tr>
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Log Title:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:600;">${title}</td>
                </tr>
                <tr style="border-bottom:1px solid #f0f0f5;">
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Log Time:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;">${formattedDateTime}</td>
                </tr>
                <tr>
                  <td style="padding:14px 0;font-size:14px;color:#88889d;vertical-align:top;font-weight:500;">Message:</td>
                  <td style="padding:14px 0;font-size:14px;color:#1a1a2e;text-align:right;font-weight:500;line-height:1.4;">${message}</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Warning Box -->
          <tr>
            <td style="padding:16px 40px 40px 40px;border-top:1px solid #f0f0f5;">
              <div style="background-color:#ffebee;border:1px solid #ef9a9a;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#b71c1c;line-height:1.6;font-weight:500;">
                  🛑&nbsp;<strong>CRITICAL ACTION REQUIRED:</strong> If you did not authorize this change, please reset your password immediately, lock your account, and call our customer operations team to block any fraudulent withdrawals.
                </p>
              </div>

              <p style="margin:0;font-size:14px;color:#4f4f66;line-height:1.5;">Best Regards!</p>
              <p style="margin:4px 0 0 0;font-size:14px;color:#1a1a2e;font-weight:700;">BridgePay Team</p>
              
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;">
                <table width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="font-size:12px;color:#88889d;line-height:1.8;">
                      &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:#6c63ff;text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                      &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:#6c63ff;text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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

  private buildPaymentRequestNotificationHtml(user: UserDocument, notification: Notification): string {
    const brandColor = '#6c63ff';
    const firstName = user.firstname?.toUpperCase() || 'VALUED CUSTOMER';
    const meta = (notification.metadata ?? {}) as Record<string, unknown>;
    const websiteName = (meta.website_name as string) ?? '';
    const totalNgn = meta.total_ngn as number | undefined;
    const isReminder = meta.reminder === true;
    const isAutoCompleted = notification.title.toLowerCase().includes('auto');

    const amountBlock = totalNgn
      ? `<div style="background-color:#f8f7ff;border:1.5px dashed #d9d5ff;border-radius:10px;padding:20px;margin:20px 0;text-align:center;">
          <div style="font-size:11px;color:#88889d;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">Amount</div>
          <div style="font-size:28px;font-weight:800;color:#6c63ff;letter-spacing:-0.5px;">₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          ${websiteName ? `<div style="font-size:13px;color:#4f4f66;margin-top:6px;font-weight:600;">${websiteName}</div>` : ''}
        </div>`
      : '';

    const headerAccent = isReminder ? '#f59e0b' : isAutoCompleted ? '#10b981' : brandColor;

    const ctaUrl = 'https://app.bridgepay.com.ng/payment-requests';
    const ctaLabel = isAutoCompleted ? 'View Payment History' : 'View Payment Request';

    return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${notification.title}</title>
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
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:32px 0;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <tr>
            <td style="padding:0;font-size:0;line-height:0;text-align:center;">
              <img
                src="https://api.bridgepay.com.ng/public/banner_credit.jpg"
                alt="BridgePay Payment Request"
                style="width:100%;max-width:600px;display:block;border-top-left-radius:12px;border-top-right-radius:12px;height:auto;"
              />
            </td>
          </tr>
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;line-height:1;">Payment Request Update</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 40px 8px 40px;">
              <p style="margin:0;font-size:15px;color:#4f4f66;font-weight:600;">Hi, ${firstName}!</p>
              <p style="margin:12px 0 0 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:700;">${notification.title}</p>
              ${amountBlock}
              <p style="margin:16px 0 0 0;font-size:14px;color:#4f4f66;line-height:1.7;">${notification.message}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 40px 40px 40px;text-align:center;">
              <a href="${ctaUrl}" style="display:inline-block;background-color:${headerAccent};color:#ffffff;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;box-shadow:0 4px 10px rgba(108,99,255,0.2);">
                ${ctaLabel}
              </a>
              <div style="border-top:1px solid #f0f0f5;margin-top:32px;padding-top:24px;text-align:left;">
                <p style="margin:0;font-size:13px;color:#88889d;line-height:1.6;">
                  🔒&nbsp;<strong>Safety Notice:</strong> Never share your transaction PIN, OTP, or password with anyone. BridgePay will never ask for them.
                </p>
              </div>
            </td>
          </tr>
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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
      displayAmount = `NGN ${formatKobo(tx.amount)}`;
    } else {
      // Fallback: extract from title or message using regex
      const match = notification.message.match(/₦([0-9,.]+)/) || notification.message.match(/NGN\s*([0-9,.]+)/i);
      if (match) {
        displayAmount = `NGN ${match[1]}`;
      }
    }

    // Parse available balance from Transaction or Notification metadata fallback
    let displayBalance = 'N/A';
    const metadata = (notification.metadata ?? {}) as Record<string, unknown>;
    const rawBalance = tx?.balance ?? metadata.balance;
    if (rawBalance !== null && rawBalance !== undefined && rawBalance !== 'N/A') {
      const balanceNum = Number(rawBalance);
      if (!isNaN(balanceNum)) {
        displayBalance = `NGN ${formatKobo(balanceNum)}`;
      }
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
    const txDate = tx?.created_at ? new Date(tx.created_at) : moment.utc().toDate();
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
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:32px 0;">
    <tr>
      <td align="center">
        <!-- Main Card -->
        <table width="100%" max-width="600" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Top Geometric Header Banner -->
          <tr>
            <td style="padding:0;font-size:0;line-height:0;text-align:center;">
              <img 
                src="${isCredit ? 'https://api.bridgepay.com.ng/public/banner_credit.jpg' : 'https://api.bridgepay.com.ng/public/banner_debit.jpg'}" 
                alt="BridgePay ${accentText}" 
                style="width:100%;max-width:600px;display:block;border-top-left-radius:12px;border-top-right-radius:12px;height:auto;" 
              />
            </td>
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
                    <div style="font-size:12px;color:#88889d;font-weight:500;text-transform:uppercase;letter-spacing:1px;line-height:1;">The Smarter Way to Pay</div>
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
                You have successfully ${isCredit ? 'received' : 'sent'} a transfer of <strong style="color:#1a1a2e;">${displayAmount}</strong>. ${displayBalance !== 'N/A' ? `Your available balance is now <strong style="color:#1a1a2e;">${displayBalance}</strong>.` : ''}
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
                      &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:${brandColor};text-decoration:none;font-weight:500;">+234 913 382 0885</a>
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
          
          <!-- Bottom Brand Accent -->
          <tr>
            <td style="background-color:#f9f9fb;padding:20px 40px;border-top:1px solid #eef0f3;text-align:center;font-size:11px;color:#a3a3bb;font-weight:500;">
              Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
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
