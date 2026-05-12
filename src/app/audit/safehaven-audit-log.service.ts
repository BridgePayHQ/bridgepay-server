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
    this.model
      .create({ environment: this.environment, ...entry })
      .catch((err) =>
        this.logger.error(
          `Failed to write SafeHaven audit log (${entry.operation_type})`,
          err,
        ),
      );
  }
}
