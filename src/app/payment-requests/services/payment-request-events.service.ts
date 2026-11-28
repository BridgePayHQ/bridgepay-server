import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, mongo } from 'mongoose';
import {
  PaymentRequest,
  PaymentRequestDocument,
  PaymentRequestStatus,
} from '../schemas/payment-request.schema';
import { NotificationService } from '../../notifications/notification.service';
import { ASSISTANTS_ROOM } from '../../notifications/notification.gateway';
import { PaymentRequestQueueAlertsService } from './payment-request-queue-alerts.service';

/** The socket event the apps listen for to refresh a payment request. */
export const PAYMENT_REQUEST_UPDATED = 'payment_request_updated';

/** What the owner and the assigned assistant receive. */
export interface PaymentRequestUpdatedPayload {
  id: string;
  status: string;
  website_name: string | null;
  assigned_assistant_id: string | null;
  updated_at: string;
}

/** Fields whose change matters to someone watching a request. */
const WATCHED_FIELDS = [
  'status',
  'assigned_assistant_id',
  'assistant_completed_at',
  'completed_at',
];

const MAX_RETRY_MS = 30_000;

/**
 * Pushes every payment request state change to the apps as it happens.
 *
 * A request's status is changed in many places (the user, the assistant, the
 * admin, webhooks, the auto-close job), so rather than emitting from each, this
 * watches the collection with a MongoDB change stream and emits
 * `payment_request_updated` on any change to a watched field:
 *   - to the owner (`user:<user_id>`) and the assigned assistant, with the status;
 *   - to every payment assistant (ASSISTANTS_ROOM), `{ id, status }` only, so
 *     queues refresh when a request is funded, picked or released.
 *
 * This is state sync, not an alert: it is sent straight to the socket, not
 * queued, and does not depend on notification preferences. The apps refetch the
 * request when it arrives. Alerts (toast, push, email) still go through
 * NotificationService as before.
 *
 * Needs a replica set (Atlas is one). Set PAYMENT_REQUEST_EVENTS_ENABLED=false
 * to turn it off, e.g. against a standalone local mongod.
 */
@Injectable()
export class PaymentRequestEventsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(PaymentRequestEventsService.name);
  private stream: mongo.ChangeStream | null = null;
  private resumeToken: unknown = null;
  private retryMs = 1_000;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    @InjectModel(PaymentRequest.name)
    private readonly paymentRequestModel: Model<PaymentRequestDocument>,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
    private readonly queueAlerts: PaymentRequestQueueAlertsService,
  ) {}

  onApplicationBootstrap() {
    if (this.configService.get<string>('PAYMENT_REQUEST_EVENTS_ENABLED') === 'false') {
      this.logger.log('Payment request live events are off (PAYMENT_REQUEST_EVENTS_ENABLED=false)');
      return;
    }
    this.open();
  }

  async onModuleDestroy() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    await this.stream?.close().catch(() => undefined);
    this.stream = null;
  }

  private open() {
    if (this.stopped) return;
    try {
      const stream = this.paymentRequestModel.collection.watch(
        [{ $match: { operationType: { $in: ['insert', 'update', 'replace'] } } }],
        {
          fullDocument: 'updateLookup',
          ...(this.resumeToken ? { resumeAfter: this.resumeToken } : {}),
        },
      );
      this.stream = stream;

      stream.on('change', (change: mongo.ChangeStreamDocument) => {
        this.resumeToken = change._id;
        this.retryMs = 1_000;
        try {
          this.handle(change);
        } catch (err: unknown) {
          this.logger.warn(`Could not emit a payment request update: ${String(err)}`);
        }
      });
      stream.on('error', (err: Error) => {
        this.logger.warn(`Payment request change stream error: ${err.message}`);
        this.reopen(true);
      });
      stream.on('close', () => this.reopen(false));
      this.logger.log('Watching payment requests for live updates');
    } catch (err: unknown) {
      this.logger.warn(`Could not open the payment request change stream: ${String(err)}`);
      this.reopen(true);
    }
  }

  /** Reopen after a pause; after an error, without the resume token (it may be stale). */
  private reopen(afterError: boolean) {
    if (this.stopped || this.retryTimer) return;
    const stream = this.stream;
    this.stream = null;
    stream?.removeAllListeners();
    void stream?.close().catch(() => undefined);
    if (afterError) this.resumeToken = null;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, wait);
  }

  private handle(change: mongo.ChangeStreamDocument) {
    if (
      change.operationType !== 'insert' &&
      change.operationType !== 'update' &&
      change.operationType !== 'replace'
    ) {
      return;
    }
    if (change.operationType === 'update') {
      const updated = Object.keys(change.updateDescription?.updatedFields ?? {});
      const removed = change.updateDescription?.removedFields ?? [];
      const relevant = [...updated, ...removed].some((f) =>
        WATCHED_FIELDS.includes(f.split('.')[0]),
      );
      if (!relevant) return;
    }

    const doc = change.fullDocument as
      | (Partial<PaymentRequest> & { _id: unknown; user_id?: string })
      | undefined;
    if (!doc?.user_id || !doc.status) return;

    const payload: PaymentRequestUpdatedPayload = {
      id: String(doc._id),
      status: String(doc.status),
      website_name: (doc.website_name as string | undefined) ?? null,
      assigned_assistant_id: doc.assigned_assistant_id
        ? String(doc.assigned_assistant_id)
        : null,
      updated_at: new Date().toISOString(),
    };

    this.notificationService.emitSocketEvent(
      String(doc.user_id),
      PAYMENT_REQUEST_UPDATED,
      payload,
    );
    if (payload.assigned_assistant_id) {
      this.notificationService.emitSocketEvent(
        payload.assigned_assistant_id,
        PAYMENT_REQUEST_UPDATED,
        payload,
      );
    }
    // Queues: every assistant, the bare minimum (no owner, no amounts).
    this.notificationService.emitToRoom(ASSISTANTS_ROOM, PAYMENT_REQUEST_UPDATED, {
      id: payload.id,
      status: payload.status,
    });

    // A request just entered the queue: alert the assistants (an alert, not
    // just a queue refresh). announce() alerts once per entry into the queue.
    if (payload.status === String(PaymentRequestStatus.FUNDED) && !payload.assigned_assistant_id) {
      this.queueAlerts.announce(payload.id).catch((err: unknown) =>
        this.logger.warn(`Could not alert assistants about PR ${payload.id}: ${String(err)}`),
      );
    }
  }
}
