import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  SafeHavenAuditLog,
  SafeHavenAuditLogDocument,
  SafeHavenOperationType,
} from './schemas/safehaven-audit-log.schema';

export { SafeHavenOperationType };

export interface SafeHavenAuditEntry {
  user_id?: string;
  operation_type: SafeHavenOperationType;
  request_payload?: Record<string, unknown>;
  raw_response?: Record<string, unknown>;
  outcome: 'success' | 'failed';
  error_message?: string | null;
  reference?: string | null;
}

@Injectable()
export class SafeHavenAuditLogService {
  private readonly logger = new Logger(SafeHavenAuditLogService.name);
  private readonly environment: string;

  constructor(
    @InjectModel(SafeHavenAuditLog.name)
    private readonly model: Model<SafeHavenAuditLogDocument>,
    private readonly configService: ConfigService,
  ) {
    this.environment =
      configService.get<string>('NODE_ENV') === 'production'
        ? 'production'
        : 'sandbox';
  }

  /** Fire-and-forget. Never awaited — never blocks the caller. */
  log(entry: SafeHavenAuditEntry): void {
    // ACCOUNT_FETCH is highly repetitive (triggered on every dashboard load) and causes DB verbosity.
    // We explicitly bypass logging this operation type, while preserving critical events (webhooks, transfers, etc.)
    if (entry.operation_type === SafeHavenOperationType.ACCOUNT_FETCH) {
      return;
    }

    this.model
      .create({ environment: this.environment, ...entry })
      .catch((err) =>
        this.logger.error(
          `Failed to write SafeHaven audit log (${entry.operation_type})`,
          err,
        ),
      );
  }

  /**
   * One person's latest calls of one kind, newest first, without the
   * request payload (it carries identity numbers). Redact raw_response
   * before showing it to anyone.
   */
  async recent(
    userId: string,
    operationType: SafeHavenOperationType,
    limit = 20,
  ): Promise<
    {
      created_at: Date;
      outcome: string;
      error_message: string | null;
      environment: string;
      reference: string | null;
      raw_response: Record<string, unknown> | null;
    }[]
  > {
    const rows = await this.model
      .find({ user_id: userId, operation_type: operationType })
      .sort({ created_at: -1 })
      .limit(limit)
      .select('created_at outcome error_message environment reference raw_response')
      .lean<
        {
          created_at: Date;
          outcome: string;
          error_message?: string | null;
          environment: string;
          reference?: string | null;
          raw_response?: Record<string, unknown> | null;
        }[]
      >();
    return rows.map((r) => ({
      created_at: r.created_at,
      outcome: r.outcome,
      error_message: r.error_message ?? null,
      environment: r.environment,
      reference: r.reference ?? null,
      raw_response: r.raw_response ?? null,
    }));
  }
}
