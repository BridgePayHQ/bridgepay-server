import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Session, SessionSchema } from './schemas/session.schema';
import { SessionService } from './services/session.service';
import { SecurityController } from './controllers/security.controller';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([{ name: Session.name, schema: SessionSchema }]),
  ],
  controllers: [SecurityController],
  providers: [SessionService],
  exports: [SessionService],
})
export class SecurityModule {}
