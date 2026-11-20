import { Controller, ExecutionContext, ForbiddenException, Get } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Roles } from '@common/decorators';
import { UserRole } from '../enums/roles.enum';
import { RolesGuard } from './roles.guard';

@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@Controller('admin/example')
class ClassRolesController {
  @Get()
  list() {
    return [];
  }

  @Get('open')
  @Roles(UserRole.USER)
  open() {
    return [];
  }
}

@Controller('example')
class NoRolesController {
  @Get()
  list() {
    return [];
  }
}

const contextFor = (cls: object, handler: string, roles?: UserRole[]) =>
  ({
    getHandler: () => (cls as { prototype: Record<string, unknown> }).prototype[handler],
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => ({ user: roles ? { roles } : undefined }) }),
  }) as unknown as ExecutionContext;

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  it('enforces roles set on the controller', () => {
    expect(() => guard.canActivate(contextFor(ClassRolesController, 'list', [UserRole.USER]))).toThrow(
      ForbiddenException,
    );
    expect(guard.canActivate(contextFor(ClassRolesController, 'list', [UserRole.ADMIN]))).toBe(true);
  });

  it('lets a method override the controller roles', () => {
    expect(guard.canActivate(contextFor(ClassRolesController, 'open', [UserRole.USER]))).toBe(true);
  });

  it('allows routes with no roles at all', () => {
    expect(guard.canActivate(contextFor(NoRolesController, 'list'))).toBe(true);
  });

  it('refuses a request with no user', () => {
    expect(() => guard.canActivate(contextFor(ClassRolesController, 'list'))).toThrow(
      ForbiddenException,
    );
  });
});
