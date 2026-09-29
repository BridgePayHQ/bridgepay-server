import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  UnauthorizedException,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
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
  @UsePipes(new ValidationPipe({ transform: true }))
  @ApiOperation({ summary: 'Receive SafeHaven webhook events' })
  async handleSafeHaven(
    @Headers() headers: Record<string, string>,
    @Body() payload: SafeHavenWebhookPayload,
  ) {
    // Verify the shared secret SafeHaven sends with every webhook call.
    // Set SAFEHAVEN_WEBHOOK_SECRET in your environment to the value shown in
    // the SafeHaven dashboard (Settings → Notifications → Webhook).
    // The header name below ('x-ibs-signature') should be confirmed against
    // what SafeHaven actually sends — update if their header differs.
    const expectedSecret = this.configService.get<string>(
      'SAFEHAVEN_WEBHOOK_SECRET',
    );
    if (
      !expectedSecret &&
      this.configService.get<string>('NODE_ENV') === 'production'
    ) {
      // Never accept unauthenticated credit/debit events in production: an
      // unsigned webhook could mint balances.
      this.logger.error(
        'SAFEHAVEN_WEBHOOK_SECRET is not set — refusing webhook in production',
      );
      throw new UnauthorizedException('Webhook signature not configured');
    }
    if (expectedSecret) {
      const receivedSecret = headers['x-ibs-signature'];
      if (!receivedSecret || receivedSecret !== expectedSecret) {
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
