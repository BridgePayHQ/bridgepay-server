import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
} from '@nestjs/common';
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
  async handleSafeHaven(@Body() payload: SafeHavenWebhookPayload) {
    try {
      await this.webhookService.handleWebhook(payload);
    } catch (err) {
      this.logger.error('Unhandled error in SafeHaven webhook processing', err);
    }
    return null;
  }
}
