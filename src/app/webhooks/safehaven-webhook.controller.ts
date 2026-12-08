import { createHash, timingSafeEqual } from 'crypto';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  SAFEHAVEN_WEBHOOK_JOB,
  SAFEHAVEN_WEBHOOK_QUEUE,
} from './safehaven-webhook.processor';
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
    @InjectQueue(SAFEHAVEN_WEBHOOK_QUEUE)
    private readonly webhookQueue: Queue,
  ) {}

  /**
   * SafeHaven posts to this endpoint for:
   *   - eventType "account.credit"          — credit to an account
   *   - eventType "account.debit"           — debit from an account ("Created")
   *   - eventType "outward.transfer"        — final result of an outgoing transfer
   *   - type      "virtualAccount.transfer" — credit to a virtual account
   *
   * Responds 200 once the event is queued; SafeHavenWebhookProcessor
   * processes it with retries. 500 only when it could be neither queued
   * nor processed, so the delivery can be resent from SafeHaven's dashboard.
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

    // Answer SafeHaven as soon as the event is safely queued; the processor
    // does the work, with retries (SafeHavenWebhookProcessor).
    try {
      // Bounded: with Redis down, add() can wait on a reconnect indefinitely.
      // If it lands late as well, the event is processed twice, which the
      // replay locks and unique references make harmless.
      await withTimeout(
        this.webhookQueue.add(SAFEHAVEN_WEBHOOK_JOB, payload, {
          attempts: 6,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: false,
        }),
        QUEUE_ADD_TIMEOUT_MS,
      );
      return null;
    } catch (queueErr) {
      this.logger.error(
        'Could not queue SafeHaven webhook; processing it in the request instead',
        queueErr,
      );
    }

    // Queue unavailable (Redis down): process it now. If that fails too,
    // answer 500 so the delivery shows as failed in SafeHaven's webhook log
    // and can be resent from there, instead of being lost behind a 200.
    try {
      await this.webhookService.handleWebhook(payload);
    } catch (err) {
      this.logger.error(
        'SafeHaven webhook could not be queued or processed; answering 500 so it can be resent',
        err,
      );
      throw new InternalServerErrorException('Webhook not processed');
    }
    return null;
  }
}

/** How long queuing a webhook may take before it is processed inline. */
const QUEUE_ADD_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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
