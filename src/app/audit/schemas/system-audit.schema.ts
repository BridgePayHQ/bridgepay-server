import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

export enum AuditActionType {
  CREATE = 'CREATE',
  READ = 'READ',
  UPDATE = 'UPDATE',
  DELETE = 'DELETE',
  LOGIN = 'LOGIN',
  LOGOUT = 'LOGOUT',
  SYSTEM_CONFIG = 'SYSTEM_CONFIG',
  PERMISSION_CHANGE = 'PERMISSION_CHANGE',
  INTEGRATION = 'INTEGRATION',
  PAYMENT = 'PAYMENT',
  OTHER = 'OTHER',
}

export enum AuditStatus {
  SUCCESS = 'SUCCESS',
  FAILURE = 'FAILURE',
  WARNING = 'WARNING',
  INFO = 'INFO',
}

export interface AuditChange {
  field: string;
  old_value?: any;
  new_value?: any;
}

@Schema({
  collection: 'system_audit_logs',
  timestamps: true,
})
export class SystemAudit {
  @Prop({ type: String, enum: AuditActionType, required: true, index: true })
  action_type: AuditActionType;

  @Prop({ type: String, required: true, index: true })
  entity_type: string;

  @Prop({ type: String, required: true, index: true })
  entity_id: string;

  @Prop({ type: String, required: true, index: true })
  user_id: string;

  @Prop({
    type: [
      {
        field: String,
        old_value: MongooseSchema.Types.Mixed,
        new_value: MongooseSchema.Types.Mixed,
      },
    ],
    default: [],
  })
  changes: AuditChange[];

  @Prop({ type: String, required: true })
  ip_address: string;

  @Prop({ type: String })
  user_agent: string;

  @Prop({ type: String, enum: AuditStatus, required: true, index: true })
  status: AuditStatus;

  @Prop({ type: String })
  details: string;

  @Prop({ type: Object, default: {} })
  metadata: Record<string, any>;

  @Prop({ required: true, default: Date.now })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export type SystemAuditDocument = SystemAudit & Document;
export const SystemAuditSchema = SchemaFactory.createForClass(SystemAudit);
