/**
 * @deprecated This schema has been moved to SecurityModule in src/app/security/schemas/session.schema.ts
 */
import { SchemaFactory } from '@nestjs/mongoose';

export class UserSession {}
export const UserSessionSchema = SchemaFactory.createForClass(UserSession);
