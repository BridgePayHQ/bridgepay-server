import { Module } from '@nestjs/common';
import { SafeHavenService } from './safehaven.service';

/**
 * Provides and exports SafeHavenService for use by any feature module
 * that needs to interact with the SafeHaven API.
 */
@Module({
  providers: [SafeHavenService],
  exports: [SafeHavenService],
})
export class SafeHavenModule {}
