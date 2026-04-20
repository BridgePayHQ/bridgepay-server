import { Module } from '@nestjs/common';
import { SafeHavenService } from './safehaven.service';
import { SafeHavenAuthService } from './safehaven-auth.service';

/**
 * Provides and exports SafeHavenService for use by any feature module
 * that needs to interact with the SafeHaven API.
 */
@Module({
  providers: [SafeHavenService, SafeHavenAuthService],
  exports: [SafeHavenService, SafeHavenAuthService],
})
export class SafeHavenModule {}
