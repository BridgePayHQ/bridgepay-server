import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { KYCService } from '../services/kyc.service';

@Injectable()
export class KYCListener {
  private readonly logger = new Logger(KYCListener.name);

  constructor(private readonly kycService: KYCService) {}

  @OnEvent('user.address.updated', { async: true })
  async handleUserAddressUpdated(payload: { userId: string }) {
    this.logger.log(`Handling user.address.updated event for user ${payload.userId}`);
    try {
      await this.kycService.evaluateUserTier(payload.userId);
    } catch (error) {
      this.logger.error(
        `Failed to evaluate user tier after address update for user ${payload.userId}`,
        error,
      );
    }
  }
}
