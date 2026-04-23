import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ collection: 'provider_health', timestamps: true })
export class ProviderHealth {
  @Prop({ required: true, unique: true })
  provider_name: string;

  @Prop({ required: true, default: 'UP' })
  status: 'UP' | 'DOWN' | 'DEGRADED';

  @Prop()
  last_check: Date;

  @Prop()
  last_failure?: Date;

  @Prop()
  failure_reason?: string;

  @Prop({ type: Number, default: 0 })
  response_time_ms: number;

  @Prop({ required: true, default: Date.now })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export type ProviderHealthDocument = ProviderHealth & Document;
export const ProviderHealthSchema = SchemaFactory.createForClass(ProviderHealth);
