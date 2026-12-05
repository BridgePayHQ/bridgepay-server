import type { ConfigService } from '@nestjs/config';

/** Who the business app's emails come from: "BridgePay <no-reply@…>". */
export function senderAddress(config: Pick<ConfigService, 'get'>): string {
  const name = config.get<string>('RESEND_SENDER_NAME') ?? 'BridgePay';
  const email =
    config.get<string>('RESEND_SENDER_EMAIL') ??
    config.get<string>('MAIL_FROM', 'no-reply@bridgepay.com.ng');
  return `${name} <${email}>`;
}
