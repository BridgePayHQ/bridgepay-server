import * as moment from 'moment';
import { Injectable, UnauthorizedException, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import { RefreshToken, RefreshTokenDocument } from '../schemas/refresh-token.schema';
import { SessionService } from '../../security/services/session.service';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '@common/enums/status.enum';

@Injectable()
export class RefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);
  // Expiration set to 30 days in milliseconds
  private readonly REFRESH_TOKEN_TTL = 30 * 24 * 60 * 60 * 1000;

  constructor(
    @InjectModel(RefreshToken.name)
    private readonly refreshTokenModel: Model<RefreshTokenDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly sessionService: SessionService,
  ) {}

  /**
   * Hashes a raw token string using SHA-256
   */
  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Generates a unique secure random token string
   */
  private generateRawToken(): string {
    return crypto.randomBytes(40).toString('hex');
  }

  /**
   * Creates and stores a new refresh token for a user and session
   */
  async createRefreshToken(userId: string, sessionId: string): Promise<string> {
    const rawToken = this.generateRawToken();
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + this.REFRESH_TOKEN_TTL);

    await this.refreshTokenModel.create({
      user_id: userId,
      session_id: sessionId,
      token_hash: tokenHash,
      expires_at: expiresAt,
      is_revoked: false,
    });

    return rawToken;
  }

  /**
   * Validates and rotates an existing refresh token (Token Rotation).
   * Detects reuse and triggers immediate session revocation if reuse is found.
   */
  async rotateRefreshToken(
    rawToken: string,
  ): Promise<{ newRawToken: string; userId: string; sessionId: string }> {
    if (!rawToken) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const tokenHash = this.hashToken(rawToken);

    // Find the token record in the database
    const tokenRecord = await this.refreshTokenModel.findOne({ token_hash: tokenHash });

    if (!tokenRecord) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Surface a clear account-status message ahead of the token's own
    // revoked/expired branches below — otherwise a deactivated/suspended
    // user whose old token has separately expired sees a confusing
    // "refresh token expired" error instead of the real reason they're
    // being signed out.
    const user = await this.userModel.findById(tokenRecord.user_id).select('is_deactivated status').lean();

    if (!user) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
      throw new UnauthorizedException('Your account has been deactivated. Please contact support for assistance.');
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new UnauthorizedException('Your account has been suspended. Please contact support for assistance.');
    }

    if (user.status === UserStatus.INACTIVE) {
      throw new UnauthorizedException('Your account is inactive. Please contact support for assistance.');
    }

    // Token Reuse / Replay Detection:
    // If a token is already revoked, it means it has already been used to perform a rotation once.
    // If it is presented again, this is a clear sign of token theft!
    if (tokenRecord.is_revoked) {
      this.logger.warn(
        `Replay attack detected! Revoked refresh token presented: ${rawToken.substring(0, 10)}... for session: ${tokenRecord.session_id}. Revoking entire session.`,
      );

      // Immediately revoke the active session and all its associated refresh tokens
      await Promise.all([
        this.refreshTokenModel.updateMany({ session_id: tokenRecord.session_id }, { is_revoked: true }),
        this.sessionService.revokeSession(tokenRecord.user_id, tokenRecord.session_id),
      ]);

      throw new UnauthorizedException('Compromised session — all active tokens revoked');
    }

    // Check if token is expired
    if (tokenRecord.expires_at < moment.utc().toDate()) {
      // Mark it as revoked anyway to keep DB tidy
      tokenRecord.is_revoked = true;
      await tokenRecord.save();
      throw new UnauthorizedException('Refresh token has expired');
    }

    // Atomically revoke the old refresh token
    tokenRecord.is_revoked = true;
    await tokenRecord.save();

    // Create a new rotated refresh token under the same session
    const newRawToken = await this.createRefreshToken(
      tokenRecord.user_id,
      tokenRecord.session_id,
    );

    // Update the session last active timestamp
    this.sessionService.updateLastActive(tokenRecord.session_id).catch((err: unknown) => {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to update session activity during token refresh: ${errMsg}`);
    });

    return {
      newRawToken,
      userId: tokenRecord.user_id,
      sessionId: tokenRecord.session_id,
    };
  }

  /**
   * Revokes a single refresh token by its raw string
   */
  async revokeRefreshToken(rawToken: string): Promise<void> {
    if (!rawToken) return;
    const tokenHash = this.hashToken(rawToken);
    
    const tokenRecord = await this.refreshTokenModel.findOne({ token_hash: tokenHash });
    if (tokenRecord) {
      tokenRecord.is_revoked = true;
      await tokenRecord.save();
      
      // Also revoke the underlying session
      await this.sessionService.revokeSession(tokenRecord.user_id, tokenRecord.session_id);
    }
  }

  /**
   * Revokes all refresh tokens associated with a session
   */
  async revokeAllForSession(sessionId: string): Promise<void> {
    await this.refreshTokenModel.updateMany({ session_id: sessionId }, { is_revoked: true });
  }

  /**
   * Revokes all refresh tokens for a user
   */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.refreshTokenModel.updateMany({ user_id: userId }, { is_revoked: true });
  }
}
