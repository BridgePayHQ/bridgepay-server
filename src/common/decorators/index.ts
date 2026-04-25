import {
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
} from '@nestjs/common';
import { Request } from 'express';

export {
  ResponseMessage,
  HateoasLinks,
} from '../interceptors/response.interceptor';
export { Idempotent } from './idempotent.decorator';
export type { IdempotentOptions } from './idempotent.decorator';
export type {
  HateoasLink,
  HateoasLinksMap,
  HateoasLinksFactory,
  ApiResponse,
} from '../interceptors/response.interceptor';

/**
 * Extract the authenticated user from the request.
 *
 * @example
 *   @Get('profile')
 *   async getProfile(@CurrentUser() user: UserDocument) { ... }
 *
 *   // Or extract a specific property:
 *   @Get('profile')
 *   async getProfile(@CurrentUser('id') userId: string) { ... }
 */
export const CurrentUser = createParamDecorator(
  (data: string | undefined, ctx: ExecutionContext) => {
    const request = ctx
      .switchToHttp()
      .getRequest<Request & { user?: Record<string, unknown> }>();
    const user = request.user;
    return data ? user?.[data] : user;
  },
);

/**
 * Mark a route or controller as publicly accessible (skip JWT auth).
 *
 * @example
 *   @Public()
 *   @Get('health')
 *   checkHealth() { ... }
 */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Require specific role(s) to access a route.
 *
 * @example
 *   @Roles(UserRole.ADMIN)
 *   @Get('users')
 *   getAllUsers() { ... }
 */
export const ROLES_KEY = 'roles';
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

/**
 * Require specific permission(s) to access a route.
 *
 * @example
 *   @RequirePermissions(Permission.VIEW_CARD)
 *   @Get('cards')
 *   getCards() { ... }
 */
export const PERMISSIONS_KEY = 'permissions';
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
