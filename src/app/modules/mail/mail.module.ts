import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MailService } from './mail.service';
import { MailEventListener } from './listeners/mail.listener';
import { MarketingMailService } from './marketing-mail.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [MailService, MailEventListener, MarketingMailService],
  exports: [MailService, MarketingMailService],
})
export class MailModule {}
