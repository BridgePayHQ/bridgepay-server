import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { AuditModule } from '../audit/audit.module';
import {
  AssistantInvite,
  AssistantInviteSchema,
} from './schemas/assistant-invite.schema';
import { Assistant, AssistantSchema } from './schemas/assistant.schema';
import {
  RegistrationSession,
  RegistrationSessionSchema,
} from '../auth/schemas/registration-session.schema';
import { AssistantRegistrationService } from './services/assistant-registration.service';
import { AssistantRegistrationController } from './controllers/assistant-registration.controller';
import { AssistantAuthService } from './services/assistant-auth.service';
import { AssistantAuthController } from './controllers/assistant-auth.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AssistantInvite.name, schema: AssistantInviteSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: RegistrationSession.name, schema: RegistrationSessionSchema },
    ]),
    SafeHavenModule,
    AuditModule,
  ],
  controllers: [AssistantRegistrationController, AssistantAuthController],
  providers: [AssistantRegistrationService, AssistantAuthService],
  exports: [AssistantRegistrationService, AssistantAuthService],
})
export class AssistantsModule {}
