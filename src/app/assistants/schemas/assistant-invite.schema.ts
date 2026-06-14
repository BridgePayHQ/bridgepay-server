import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AssistantInviteDocument = HydratedDocument<AssistantInvite>;

export enum AssistantInviteStatus {
  PENDING = 'PENDING',
  ACCEPTED = 'ACCEPTED',
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'assistant_invites',
})
export class AssistantInvite {
  @Prop({ required: true, lowercase: true, trim: true })
  email: string;

  @Prop({ required: true })
  firstname: string;

  @Prop({ required: true })
  lastname: string;

  /** Random 64-hex-char token embedded in the invite link. */
  @Prop({ required: true, unique: true, index: true })
  token: string;

  @Prop({
    type: String,
    enum: Object.values(AssistantInviteStatus),
    default: AssistantInviteStatus.PENDING,
  })
  status: AssistantInviteStatus;

  @Prop({ required: true })
  invited_by_id: string;

  /**
   * MongoDB TTL index: document is automatically deleted when this timestamp is reached.
   * Defaults to 7 days from creation.
   */
  @Prop({
    type: Date,
    expires: 0,
    default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  })
  expires_at: Date;

  created_at: Date;
  updated_at: Date;
}

export const AssistantInviteSchema = SchemaFactory.createForClass(AssistantInvite);
