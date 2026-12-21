import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  MerchantUser,
  MerchantUserSchema,
} from '../merchants/schemas/merchant-user.schema';
import { Assistant, AssistantSchema } from '../assistants/schemas/assistant.schema';
import {
  RegistrationSession,
  RegistrationSessionSchema,
} from '../auth/schemas/registration-session.schema';
import { IdentityDuplicatesService } from './identity-duplicates.service';
import { IdentityLookupLimitsService } from './identity-lookup-limits.service';

/**
 * One BVN/NIN, one account of each kind (personal, business, assistant),
 * and limits on the paid BVN/NIN lookups made while signing up.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: MerchantUser.name, schema: MerchantUserSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: RegistrationSession.name, schema: RegistrationSessionSchema },
    ]),
  ],
  providers: [IdentityDuplicatesService, IdentityLookupLimitsService],
  exports: [IdentityDuplicatesService, IdentityLookupLimitsService],
})
export class IdentityDuplicatesModule {}
