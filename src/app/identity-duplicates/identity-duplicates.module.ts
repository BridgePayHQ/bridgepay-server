import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  MerchantUser,
  MerchantUserSchema,
} from '../merchants/schemas/merchant-user.schema';
import { Assistant, AssistantSchema } from '../assistants/schemas/assistant.schema';
import { IdentityDuplicatesService } from './identity-duplicates.service';

/** One BVN/NIN, one account of each kind (personal, business, assistant). */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: MerchantUser.name, schema: MerchantUserSchema },
      { name: Assistant.name, schema: AssistantSchema },
    ]),
  ],
  providers: [IdentityDuplicatesService],
  exports: [IdentityDuplicatesService],
})
export class IdentityDuplicatesModule {}
