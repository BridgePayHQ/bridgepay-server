import { IdentityDuplicatesModule } from '../identity-duplicates/identity-duplicates.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { AuditModule } from '../audit/audit.module';
import { SettingsModule } from '../master/settings/settings.module';
import {
  AssistantInvite,
  AssistantInviteSchema,
} from './schemas/assistant-invite.schema';
import { Assistant, AssistantSchema } from './schemas/assistant.schema';
import {
  RegistrationSession,
  RegistrationSessionSchema,
} from '../auth/schemas/registration-session.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import {
  PaymentRequest,
  PaymentRequestSchema,
} from '../payment-requests/schemas/payment-request.schema';
import {
  AssistantCard,
  AssistantCardSchema,
} from './schemas/assistant-card.schema';
import { AssistantRegistrationService } from './services/assistant-registration.service';
import { AssistantRegistrationController } from './controllers/assistant-registration.controller';
import { AssistantAuthService } from './services/assistant-auth.service';
import { AssistantAuthController } from './controllers/assistant-auth.controller';
import { AssistantService } from './services/assistant.service';
import { AssistantController } from './controllers/assistant.controller';

@Module({
  imports: [
    IdentityDuplicatesModule,
    MongooseModule.forFeature([
      { name: AssistantInvite.name, schema: AssistantInviteSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: RegistrationSession.name, schema: RegistrationSessionSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: PaymentRequest.name, schema: PaymentRequestSchema },
      { name: AssistantCard.name, schema: AssistantCardSchema },
    ]),
    SafeHavenModule,
    AuditModule,
    SettingsModule,
  ],
  controllers: [
    AssistantRegistrationController,
    AssistantAuthController,
    AssistantController,
  ],
  providers: [
    AssistantRegistrationService,
    AssistantAuthService,
    AssistantService,
  ],
  exports: [AssistantRegistrationService, AssistantAuthService, AssistantService],
})
export class AssistantsModule {}
