import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { MailService } from '../mail.service';
import { MailEvents, SendBulkMailEvent, SendMailEvent } from '../events/mail.events';

@Injectable()
export class MailEventListener {
  private readonly logger = new Logger(MailEventListener.name);

  constructor(private readonly mailService: MailService) {}

  @OnEvent(MailEvents.SEND_SINGLE, { async: true })
  async handleSendMail(event: SendMailEvent): Promise<void> {
    try {
      await this.mailService.sendMail(event.options);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const recipient = Array.isArray(event.options.to)
        ? event.options.to.join(', ')
        : event.options.to;
      this.logger.error(`Failed to send mail to ${recipient}: ${msg}`);
    }
  }

  @OnEvent(MailEvents.SEND_BULK, { async: true })
  async handleSendBulkMail(event: SendBulkMailEvent): Promise<void> {
    const { baseOptions, recipients, batchSize } = event;

    this.logger.log(
      `Processing bulk mail: ${recipients.length} recipients in batches of ${batchSize}`,
    );

    for (let i = 0; i < recipients.length; i += batchSize) {
      const batch = recipients.slice(i, i + batchSize);

      const settled = await Promise.allSettled(
        batch.map((to) => this.mailService.sendMail({ ...baseOptions, to })),
      );

      settled.forEach((result, index) => {
        if (result.status === 'rejected') {
          this.logger.error(
            `Bulk mail failed for ${batch[index]}: ${result.reason}`,
          );
        }
      });

      const isLastBatch = i + batchSize >= recipients.length;
      if (!isLastBatch) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    this.logger.log(`Bulk mail dispatch complete for ${recipients.length} recipients`);
  }
}
