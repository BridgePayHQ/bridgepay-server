import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Request } from 'express';
import {
  RegistrationSession,
  RegistrationSessionDocument,
  RegistrationStep,
} from '../schemas/registration-session.schema';

// ─── Step requirement decorator ───────────────────────────────────────────────

export const REQUIRED_REGISTRATION_STEP_KEY = 'required_registration_step';

/**
 * Declare the minimum RegistrationStep a session must have reached
 * before the decorated endpoint can be accessed.
 *
 * @example
 *   @RequireRegistrationStep(RegistrationStep.EMAIL_VERIFIED)
 *   @Post('identity')
 *   async submitIdentity(...) {}
 */
export const RequireRegistrationStep = (step: RegistrationStep) =>
  SetMetadata(REQUIRED_REGISTRATION_STEP_KEY, step);

// ─── Typed request ────────────────────────────────────────────────────────────

export interface RegistrationRequest extends Request {
  registrationSession: RegistrationSessionDocument;
}

// ─── Guard ────────────────────────────────────────────────────────────────────

interface SessionTokenPayload {
  sub: string;
  email: string;
  purpose: string;
}

/**
 * Validates the short-lived registration session token issued after step 2.
 *
 * On success, attaches the loaded `RegistrationSessionDocument` to
 * `request.registrationSession` for use by the controller/service.
 *
 * The token is a JWT signed with `REGISTRATION_JWT_SECRET` (distinct from
 * the main `JWT_SECRET`), containing:
 *   { sub: sessionId, email, purpose: 'registration' }
 */
@Injectable()
export class RegistrationSessionGuard implements CanActivate {
  constructor(
    @InjectModel(RegistrationSession.name)
    private readonly sessionModel: Model<RegistrationSessionDocument>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<RegistrationRequest>();

    const token = this.extractBearerToken(request);

    if (!token) {
      throw new UnauthorizedException(
        'Registration session token is required. Complete step 2 (email verification) first.',
      );
    }

    const payload = this.verifyToken(token);

    const session = await this.sessionModel.findById(payload.sub);

    if (!session || session.email !== payload.email) {
      throw new UnauthorizedException(
        'Registration session not found or has expired. Please restart registration.',
      );
    }

    this.assertMinimumStep(context, session);

    request.registrationSession = session;
    return true;
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private extractBearerToken(request: Request): string | null {
    const auth = request.headers['authorization'];
    if (!auth?.startsWith('Bearer ')) return null;
    return auth.substring(7);
  }

  private verifyToken(token: string): SessionTokenPayload {
    try {
      const payload = this.jwtService.verify<SessionTokenPayload>(token, {
        secret: this.configService.get<string>('REGISTRATION_JWT_SECRET'),
      });

      if (payload.purpose !== 'registration') {
        throw new Error('Wrong token purpose');
      }

      return payload;
    } catch (error) {
      console.error('JWT Verification Error:', error);
      throw new UnauthorizedException(
        'Invalid or expired registration session token.',
      );
    }
  }

  private assertMinimumStep(
    context: ExecutionContext,
    session: RegistrationSessionDocument,
  ): void {
    const required = this.reflector.get<RegistrationStep | undefined>(
      REQUIRED_REGISTRATION_STEP_KEY,
      context.getHandler(),
    );

    if (required !== undefined && session.step < required) {
      const stepNames: Record<RegistrationStep, string> = {
        [RegistrationStep.EMAIL_OTP_PENDING]: 'email verification (step 1)',
        [RegistrationStep.EMAIL_VERIFIED]: 'email verification (step 2)',
        [RegistrationStep.IDENTITY_SUBMITTED]: 'identity submission (step 3)',
        [RegistrationStep.IDENTITY_VERIFIED]: 'identity OTP verification (step 4)',
      };

      throw new BadRequestException(
        `Please complete ${stepNames[required] ?? `step ${required}`} before proceeding.`,
      );
    }
  }
}
