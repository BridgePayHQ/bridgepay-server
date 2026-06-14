import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Session, SessionSchema } from './schemas/session.schema';
import { SessionService } from './services/session.service';
import { NextOfKinService } from './services/next-of-kin.service';
import { SecurityController } from './controllers/security.controller';
import { NextOfKin, NextOfKinSchema } from '@common/schemas/next-of-kin.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Address, AddressSchema } from '@common/schemas/address.schema';
import { Admin, AdminSchema } from '../admin/schemas/admin.schema';
import { Assistant, AssistantSchema } from '../assistants/schemas/assistant.schema';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Admin.name, schema: AdminSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: Session.name, schema: SessionSchema },
      { name: NextOfKin.name, schema: NextOfKinSchema },
      { name: User.name, schema: UserSchema },
      { name: Address.name, schema: AddressSchema },
    ]),
  ],
  controllers: [SecurityController],
  providers: [SessionService, NextOfKinService],
  exports: [SessionService, NextOfKinService],
})
export class SecurityModule {}
