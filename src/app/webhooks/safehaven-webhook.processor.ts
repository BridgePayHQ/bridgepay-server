import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import {
  SafeHavenWebhookPayload,
  SafeHavenWebhookService,
} from './safehaven-webhook.service';

export const SAFEHAVEN_WEBHOOK_QUEUE = 'safehaven-webhooks';
export const SAFEHAVEN_WEBHOOK_JOB = 'process';

/**
 * Processes SafeHaven webhooks queued by SafeHavenWebhookController, which
 * answers SafeHaven as soon as the event is queued (SafeHaven: "Respond with
 * HTTP 200 as quickly as possible, then process the event"). A failure is
 * thrown so the queue retries it with backoff; after the last attempt the
 * job stays in the failed set, where it can be seen and replayed.
 */
@Processor(SAFEHAVEN_WEBHOOK_QUEUE, { concurrency: 5 })
export class SafeHavenWebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(SafeHavenWebhookProcessor.name);

  constructor(private readonly webhookService: SafeHavenWebhookService) {
    super();
  }

  async process(job: Job<SafeHavenWebhookPayload>): Promise<void> {
    try {
      await this.webhookService.handleWebhook(job.data);
    } catch (err) {
      const attempts = job.opts.attempts ?? 1;
      const final = job.attemptsMade + 1 >= attempts;
      this.logger.error(
        `SafeHaven webhook job ${job.id} failed (attempt ${job.attemptsMade + 1}/${attempts})${final ? ': giving up, left in the failed set' : ': will retry'}`,
        err instanceof Error ? err.stack : String(err),
      );
      throw err;
    }
  }
}
