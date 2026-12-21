import { IdentityDuplicatesModule } from '../identity-duplicates/identity-duplicates.module';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import {
  RegistrationSession,
  RegistrationSessionSchema,
} from './schemas/registration-session.schema';
import { Account, AccountSchema } from './schemas/account.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Admin, AdminSchema } from '../admin/schemas/admin.schema';
import { Assistant, AssistantSchema } from '../assistants/schemas/assistant.schema';
import { Address, AddressSchema } from '@common/schemas/address.schema';
import { RefreshToken, RefreshTokenSchema } from './schemas/refresh-token.schema';
import {
  UserDeviceCredential,
  UserDeviceCredentialSchema,
} from './schemas/user-device-credential.schema';
import { WalletsModule } from '../wallets/wallets.module';
import { OtpService } from './services/otp.service';
import { TotpService } from './services/totp.service';
import { RegistrationService } from './services/registration.service';
import { AuthService } from './services/auth.service';
import { RefreshTokenService } from './services/refresh-token.service';
import { RegistrationSessionGuard } from './guards/registration-session.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RegistrationController } from './controllers/registration.controller';
import { AuthController } from './controllers/auth.controller';
import { BiometricAuthController } from './controllers/biometric-auth.controller';
import { SecurityModule } from '../security/security.module';
import { AuditModule } from '../audit/audit.module';
import { KYCModule } from '../master/kyc/kyc.module';

import { Global, Module, forwardRef } from '@nestjs/common';

@Global()
@Module({
  imports: [
    IdentityDuplicatesModule,
    MongooseModule.forFeature([
      { name: RegistrationSession.name, schema: RegistrationSessionSchema },
      { name: Account.name, schema: AccountSchema },
      { name: User.name, schema: UserSchema },
      { name: Admin.name, schema: AdminSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: Address.name, schema: AddressSchema },
      { name: RefreshToken.name, schema: RefreshTokenSchema },
      { name: UserDeviceCredential.name, schema: UserDeviceCredentialSchema },
    ]),
    SafeHavenModule,
    WalletsModule,
    SecurityModule,
    AuditModule,
    forwardRef(() => KYCModule),
  ],
  providers: [
    OtpService,
    TotpService,
    RegistrationService,
    AuthService,
    RefreshTokenService,
    RegistrationSessionGuard,
    JwtAuthGuard,
  ],
  controllers: [RegistrationController, AuthController, BiometricAuthController],
  exports: [AuthService, OtpService, TotpService, RefreshTokenService, JwtAuthGuard],
})
export class AuthModule {}

