/**
 * @deprecated This service has been moved to SecurityModule in src/app/security/services/session.service.ts
 * This file is kept temporarily to avoid breaking existing imports during the transition.
 */
import { Injectable } from '@nestjs/common';

@Injectable()
export class SessionService {
  constructor() {
    console.warn('SessionService in UsersModule is deprecated. Use SecurityModule instead.');
  }
}
