import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class Status {
  @Prop({ required: true, unique: true })
  id: number;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  description: string;

  @Prop({ required: true, default: Date.now })
  created_at: Date;
}

export type StatusDocument = Status & Document;
export const StatusSchema = SchemaFactory.createForClass(Status);

export enum DisputeStatus {
  PENDING = 'pending',
  RESOLVED = 'resolved',
  REJECTED = 'rejected',
}

export enum KYCStatus {
  PENDING = 'Pending',
  APPROVED = 'Approved',
  REJECTED = 'Rejected',
}

export enum PaymentRequestStatus {
  PENDING = 'Pending',
  APPROVED = 'Approved',
  AWAITING_CONFIRMATION = 'Awaiting Confirmation',
  CONFIRMED = 'Confirmed',
  COMPLETED = 'Completed',
  FAILED = 'Failed',
  CANCELLED = 'Cancelled',
  EXPIRED = 'Expired',
  PROCESSING = 'Processing',
  REFUNDED = 'Refunded',
}

export enum PaymentAssistantStatus {
  PENDING = 'Pending',
  IN_PROGRESS = 'In Progress',
  COMPLETED = 'Completed',
}

export enum UserStatus {
  ACTIVE = 'Active',
  INACTIVE = 'Inactive',
  SUSPENDED = 'Suspended',
}

export enum TransactionStatus {
  PENDING = 'pending',
  COMPLETED = 'completed',
  FAILED = 'failed',
  REVERSED = 'reversed',
  PROCESSING = 'processing',
  CANCELLED = 'cancelled',
  /**
   * A refund row (type REFUND, CREDIT): money of a failed or reversed
   * payment back in the wallet. History only, never income: the balance
   * follows SafeHaven and every total counts COMPLETED rows.
   */
  REFUNDED = 'refunded',
}

export enum CardStatus {
  ACTIVE = 'Active',
  INACTIVE = 'Inactive',
  BLOCKED = 'Blocked',
  EXPIRED = 'Expired',
  FROZEN = 'Frozen',
}

export enum WalletStatus {
  ACTIVE = 'Active',
  INACTIVE = 'Inactive',
  FROZEN = 'Frozen',
}

export enum PaymentAssistantTransactionAuditLogStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  COMPLETED = 'completed',
  FAILED = 'failed',
}
