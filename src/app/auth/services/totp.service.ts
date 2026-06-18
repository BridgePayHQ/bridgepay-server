import { randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { generateSecret, generateURI, verifySync } from 'otplib';
import * as QRCode from 'qrcode';
import * as bcrypt from 'bcrypt';

@Injectable()
export class TotpService {
  private readonly APP_NAME = 'BridgePay';
  private readonly BACKUP_CODE_COUNT = 10;

  generateSecret(): string {
    return generateSecret();
  }

  async generateQrCode(
    email: string,
    secret: string,
    issuer?: string,
  ): Promise<{ qrCodeDataUrl: string; manualKey: string }> {
    const otpAuthUrl = generateURI({ issuer: issuer ?? this.APP_NAME, label: email, secret });
    const qrCodeDataUrl = await QRCode.toDataURL(otpAuthUrl);
    return { qrCodeDataUrl, manualKey: secret };
  }

  verifyToken(secret: string, token: string): boolean {
    try {
      const result = verifySync({ secret, token, epochTolerance: 60 });
      return result.valid;
    } catch {
      return false;
    }
  }

  generateBackupCodes(): string[] {
    return Array.from({ length: this.BACKUP_CODE_COUNT }, () =>
      randomBytes(4).toString('hex').toUpperCase(),
    );
  }

  async hashBackupCodes(codes: string[]): Promise<string[]> {
    return Promise.all(codes.map((code) => bcrypt.hash(code, 10)));
  }

  /** Returns the index of the matching code, or -1 if none match. */
  async findMatchingBackupCode(code: string, hashedCodes: string[]): Promise<number> {
    for (let i = 0; i < hashedCodes.length; i++) {
      const matches = await bcrypt.compare(code.toUpperCase(), hashedCodes[i]);
      if (matches) return i;
    }
    return -1;
  }
}
