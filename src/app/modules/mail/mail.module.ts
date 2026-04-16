import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MailService } from './mail.service';
import { MailEventListener } from './listeners/mail.listener';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [MailService, MailEventListener],
  exports: [MailService],
})
export class MailModule {}
