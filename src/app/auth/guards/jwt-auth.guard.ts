import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ModuleRef, Reflector } from '@nestjs/core';
import { Request } from 'express';
import { IS_PUBLIC_KEY } from '../../../common/decorators';

import { UserRole } from '../../../common/enums/roles.enum';
import { UserStatus } from '../../../common/enums/status.enum';
import { SessionService } from '../../security/services/session.service';
import { InjectModel } from '@nestjs/mongoose';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Admin, AdminDocument } from '../../admin/schemas/admin.schema';
import { Assistant, AssistantDocument } from '../../assistants/schemas/assistant.schema';
import { MerchantUser, MerchantUserDocument } from '../../merchants/schemas/merchant-user.schema';

interface JwtPayload {
  sub: string;
  email: string;
  roles: UserRole[];
  sid: string;
}

interface RequestUser {
  id: string;
  email: string;
  roles: UserRole[];
  sid: string;
}

interface AuthenticatedRequest extends Request {
  user?: RequestUser;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private reflector: Reflector,
    private sessionService: SessionService,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Admin.name) private adminModel: Model<AdminDocument>,
    private moduleRef: ModuleRef,
  ) {}

  private get assistantModel(): Model<AssistantDocument> {
    return this.moduleRef.get(getModelToken(Assistant.name), { strict: false });
  }

  private get merchantUserModel(): Model<MerchantUserDocument> {
    return this.moduleRef.get(getModelToken(MerchantUser.name), { strict: false });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractTokenFromHeader(request);
    if (!token) {
      throw new UnauthorizedException();
    }
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token, { algorithms: ['HS256'] });
      
      // Validate session
      if (payload.sid) {
        const isValid = await this.sessionService.validateSession(payload.sid);
        if (!isValid) {
          throw new UnauthorizedException('Session has been revoked');
        }
        // Update last active (fire and forget)
        this.sessionService.updateLastActive(payload.sid).catch(() => {});
      }

      // Check if user is deactivated or restricted
      let isDeactivated = false;
      let status: UserStatus | undefined;

      if (payload.roles?.includes(UserRole.USER)) {
        const user = await this.userModel.findById(payload.sub).select('is_deactivated status').lean();
        isDeactivated = user?.is_deactivated ?? false;
        status = user?.status;
      } else if (payload.roles?.includes(UserRole.PAYMENT_ASSISTANT)) {
        const assistant = await this.assistantModel.findById(payload.sub).select('status is_deactivated').lean();
        isDeactivated = (assistant as { is_deactivated?: boolean } | null)?.is_deactivated ?? false;
        status = assistant?.status;
      } else if (payload.roles?.includes(UserRole.MERCHANT)) {
        const staff = await this.merchantUserModel
          .findById(payload.sub)
          .select('status is_deactivated')
          .lean();
        isDeactivated = staff?.is_deactivated ?? false;
        status = staff?.status;
      } else {
        const admin = await this.adminModel.findById(payload.sub).select('status').lean();
        status = admin?.status;
      }
      
      if (isDeactivated || status === UserStatus.DEACTIVATED) {
        throw new UnauthorizedException('Your account has been deactivated. Please contact support for assistance.');
      }
      
      if (status === UserStatus.SUSPENDED) {
        throw new UnauthorizedException('Your account has been suspended. Please contact support for assistance.');
      }
      
      if (status === UserStatus.INACTIVE) {
        throw new UnauthorizedException('Your account is inactive. Please contact support for assistance.');
      }

      // We assign the payload to the request object here
      // so that we can access it in our route handlers
      request.user = {
        id: payload.sub,
        email: payload.email,
        roles: payload.roles,
        sid: payload.sid,
      };
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      throw new UnauthorizedException();
    }
    return true;
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
