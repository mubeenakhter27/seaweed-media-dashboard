import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService, SESSION_COOKIE } from './auth.service';
import { ROLES_KEY } from '../tenancy/principal';
import type { Role } from '../tenancy/schemas/tenancy.schemas';

/** Requires a dashboard login; attaches req.user and enforces @Roles(...) if present. */
@Injectable()
export class DashboardAuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    req.user = await this.auth.verify(req.cookies?.[SESSION_COOKIE]);
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (roles?.length && !roles.includes(req.user.role)) {
      throw new ForbiddenException('Your role does not allow this action');
    }
    return true;
  }
}
