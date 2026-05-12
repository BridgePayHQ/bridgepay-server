import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  SafeHavenAuditLog,
  SafeHavenAuditLogSchema,
} from './schemas/safehaven-audit-log.schema';
import { SafeHavenAuditLogService } from './safehaven-audit-log.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SafeHavenAuditLog.name, schema: SafeHavenAuditLogSchema },
    ]),
  ],
  providers: [SafeHavenAuditLogService],
  exports: [SafeHavenAuditLogService],
})
export class AuditModule {}
