import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import {
  RegistrationSession,
  RegistrationSessionSchema,
} from './schemas/registration-session.schema';
import { Account, AccountSchema } from './schemas/account.schema';
import {
  SafeHavenSubAccountLog,
  SafeHavenSubAccountLogSchema,
} from './schemas/safehaven-subaccount-log.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { WalletsModule } from '../wallets/wallets.module';
import { OtpService } from './services/otp.service';
import { RegistrationService } from './services/registration.service';
import { AuthService } from './services/auth.service';
import { RegistrationSessionGuard } from './guards/registration-session.guard';
import { RegistrationController } from './controllers/registration.controller';
import { AuthController } from './controllers/auth.controller';
import { SecurityModule } from '../security/security.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: RegistrationSession.name, schema: RegistrationSessionSchema },
      { name: Account.name, schema: AccountSchema },
      { name: User.name, schema: UserSchema },
      {
        name: SafeHavenSubAccountLog.name,
        schema: SafeHavenSubAccountLogSchema,
      },
    ]),
    SafeHavenModule,
    WalletsModule,
    SecurityModule,
  ],
  providers: [
    OtpService,
    RegistrationService,
    AuthService,
    RegistrationSessionGuard,
  ],
  controllers: [RegistrationController, AuthController],
  exports: [AuthService, OtpService],
})
export class AuthModule {}
