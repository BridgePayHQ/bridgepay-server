import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { User, UserDocument } from '../../users/schemas/user.schema';

/**
 * Handles authentication for existing accounts.
 * Registration is handled separately by RegistrationService.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Authenticate a user with email and password.
   *
   * @returns Access token and basic user profile on success.
   * @throws AuthException with a generic message on any failure (prevents
   *         enumeration of registered emails).
   */
  async login(email: string, password: string) {
    const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';

    const user = await this.userModel
      .findOne({ email })
      .select('+password')
      .lean<User>();

    if (!user) {
      throw new AuthException(
        INVALID_CREDENTIALS_MESSAGE,
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new AuthException(
        INVALID_CREDENTIALS_MESSAGE,
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    // Fire-and-forget last_login update — non-critical
    this.userModel
      .updateOne({ id: user.id }, { last_login: new Date() })
      .exec()
      .catch((err) =>
        this.logger.warn(`Failed to update last_login for ${email}`, err),
      );

    const accessToken = this.jwtService.sign({
      sub: user.id,
      email: user.email,
      roles: user.roles,
    });

    this.logger.log(`User logged in: ${email}`);

    return {
      accessToken,
      user: {
        id: user.id,
        email: user.email,
        firstname: user.firstname,
        lastname: user.lastname,
        roles: user.roles,
      },
    };
  }
}
