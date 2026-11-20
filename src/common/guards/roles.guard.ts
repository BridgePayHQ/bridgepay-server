import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../enums/roles.enum';
import { Permission } from '../enums/permissions.enum';

interface AuthenticatedRequest extends Request {
  user?: {
    roles?: UserRole[];
    custom_permissions?: Permission[];
  };
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // A method's own @Roles wins; otherwise the controller's applies.
    const targets = [context.getHandler(), context.getClass()];
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[] | undefined>(
      'roles',
      targets,
    );
    const requiredPermissions = this.reflector.getAllAndOverride<
      Permission[] | undefined
    >('permissions', targets);

    if (!requiredRoles && !requiredPermissions) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    if (requiredRoles) {
      const hasRole = requiredRoles.some((role) => user.roles?.includes(role));
      if (!hasRole) {
        throw new ForbiddenException('Insufficient role permissions');
      }
    }

    if (requiredPermissions) {
      const userPermissions: Permission[] = [
        ...(user.custom_permissions ?? []),
      ];

      const hasPermissions = requiredPermissions.every((permission) =>
        userPermissions.includes(permission),
      );
      if (!hasPermissions) {
        throw new ForbiddenException('Insufficient permissions');
      }
    }

    return true;
  }
}
