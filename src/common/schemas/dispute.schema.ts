import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { DisputeStatus } from './status.schema';

@Schema({ timestamps: true })
export class Dispute {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Transaction' })
  transaction_id: Types.ObjectId;

  @Prop({ required: true, type: String })
  reason: string;

  @Prop({
    required: true,
    type: String,
    enum: Object.values(DisputeStatus),
    default: DisputeStatus.PENDING,
  })
  status: DisputeStatus;

  @Prop({ type: Date })
  resolved_at?: Date;

  @Prop({ type: String })
  comments?: string;
}

export type DisputeDocument = Dispute & Document;
export const DisputeSchema = SchemaFactory.createForClass(Dispute);
