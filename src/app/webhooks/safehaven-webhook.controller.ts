import { createHash, timingSafeEqual } from 'crypto';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import {
  SafeHavenWebhookService,
  SafeHavenWebhookPayload,
} from './safehaven-webhook.service';
import { Public } from '@common/decorators';

@ApiTags('Webhooks')
@Controller('webhooks')
@Public()
// SafeHaven delivers every customer's events from a few addresses; the
// per-IP limit (100 a minute) would turn real deliveries away at volume.
@SkipThrottle()
export class SafeHavenWebhookController {
  private readonly logger = new Logger(SafeHavenWebhookController.name);

  constructor(
    private readonly webhookService: SafeHavenWebhookService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * SafeHaven posts to this endpoint for:
   *   - eventType "account.credit"         — credit to an account
   *   - eventType "account.debit"          — debit from an account
   *   - type      "virtualAccount.transfer" — credit to a virtual sub-account
   *
   * Always respond 200 immediately — SafeHaven will retry on non-2xx.
   * All processing happens inside the service; errors are logged, not thrown.
   */
  @Post('safehaven')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive SafeHaven webhook events' })
  async handleSafeHaven(
    @Headers() headers: Record<string, string>,
    // Untyped on purpose: the global pipe rejects unknown fields, and a field
    // SafeHaven adds to its payload must not turn real deliveries into 400s.
    // Nothing here is trusted anyway: consumer credits, organisation credits
    // and transfers are all confirmed with SafeHaven before money is booked.
    @Body() body: unknown,
  ) {
    const payload = toWebhookPayload(body);
    // Verify the shared secret SafeHaven sends with every webhook call.
    // Set SAFEHAVEN_WEBHOOK_SECRET in your environment to the value shown in
    // the SafeHaven dashboard (Settings → Notifications → Webhook).
    // The header name below ('x-ibs-signature') should be confirmed against
    // what SafeHaven actually sends — update if their header differs.
    const expectedSecret = this.configService.get<string>(
      'SAFEHAVEN_WEBHOOK_SECRET',
    );
    // SafeHaven documents no webhook signature, so a missing secret is not
    // refused here (that would drop every real webhook). Money is still
    // safe without it: consumer wallet credits are held until they appear on
    // the account statement (ConsumerCreditsService), and organisation
    // credits and transfers are confirmed with SafeHaven's API, before
    // anything is booked. Booking on the payload alone happens only with
    // SafeHaven mocked (development).
    if (!expectedSecret) {
      this.logger.debug(
        'SAFEHAVEN_WEBHOOK_SECRET not set — webhook accepted without a shared secret',
      );
    }
    if (expectedSecret) {
      const receivedSecret = headers['x-ibs-signature'];
      if (!sameSecret(receivedSecret, expectedSecret)) {
        this.logger.warn(
          `SafeHaven webhook rejected — invalid or missing x-ibs-signature`,
        );
        throw new UnauthorizedException('Invalid webhook signature');
      }
    }

    try {
      await this.webhookService.handleWebhook(payload);
    } catch (err) {
      this.logger.error('Unhandled error in SafeHaven webhook processing', err);
    }
    return null;
  }
}

/** Constant-time comparison, so response timing reveals nothing about the secret. */
function sameSecret(received: unknown, expected: string): boolean {
  if (typeof received !== 'string' || !received) return false;
  const a = createHash('sha256').update(received).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** The fields the handler reads, from whatever SafeHaven posted. */
function toWebhookPayload(body: unknown): SafeHavenWebhookPayload {
  const raw =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  return {
    eventType: text(raw.eventType),
    type: text(raw.type),
    data:
      raw.data && typeof raw.data === 'object'
        ? (raw.data as SafeHavenWebhookPayload['data'])
        : undefined,
  };
}
