import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';

export type AdminDocument = HydratedDocument<Admin>;

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'admins',
})
export class Admin {
  @Prop({ required: true, unique: true, index: true, lowercase: true })
  email: string;

  /** Excluded from query results by default — use `.select('+password')` when needed. */
  @Prop({ required: true, select: false })
  password: string;

  @Prop({ required: true })
  firstname: string;

  @Prop({ required: true })
  lastname: string;

  @Prop({
    type: String,
    enum: Object.values(UserRole),
    default: UserRole.ADMIN,
  })
  role: UserRole;

  @Prop({
    type: String,
    enum: Object.values(UserStatus),
    default: UserStatus.INVITED,
  })
  status: UserStatus;

  @Prop({ select: false })
  login_otp?: string;

  @Prop({ select: false })
  login_otp_expires_at?: Date;

  @Prop({ select: false, default: 0 })
  login_otp_attempts?: number;

  @Prop({ select: false })
  security_otp?: string;

  @Prop({ select: false })
  security_otp_expires_at?: Date;

  @Prop({ select: false, default: 0 })
  security_otp_attempts?: number;

  @Prop({ default: true })
  is_first_login: boolean;

  @Prop({ default: false })
  is_deactivated: boolean;

  @Prop({ required: false, nullable: true })
  deactivated_at?: Date;

  @Prop({ select: false })
  login_code?: string;

  @Prop({ select: false, default: 0 })
  login_code_attempts?: number;

  @Prop()
  last_login?: Date;

  @Prop({ required: false, nullable: true, default: null })
  fcmToken?: string;

  @Prop({ type: String })
  profile_picture?: string;

  /** List of trusted/successful login IP addresses. */
  @Prop({ type: [String], default: [] })
  ip_addresses: string[];

  /** Managed automatically by Mongoose timestamps option. */
  created_at: Date;
  updated_at: Date;
}

import paginate from 'mongoose-paginate-v2';

export const AdminSchema = SchemaFactory.createForClass(Admin);
AdminSchema.plugin(paginate);
