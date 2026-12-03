import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';

/**
 * The token a sign-up carries between its steps: good for an hour, and
 * only for registration. The same for customers, businesses and assistants.
 */
export function signRegistrationSession(
  jwtService: Pick<JwtService, 'sign'>,
  configService: Pick<ConfigService, 'get'>,
  sessionId: string,
  email: string,
): string {
  return jwtService.sign(
    { sub: sessionId, email, purpose: 'registration' },
    {
      secret: configService.get<string>('REGISTRATION_JWT_SECRET'),
      expiresIn: '1h',
    },
  );
}
