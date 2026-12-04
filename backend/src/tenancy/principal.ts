import {
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  SetMetadata,
} from '@nestjs/common';
import type { Role } from './schemas/tenancy.schemas';

/** The logged-in dashboard user, attached to req.user by DashboardAuthGuard. */
export interface Principal {
  id: string;
  username: string;
  role: Role;
  /** Empty string for superadmin. */
  prefix: string;
}

/** Who is uploading a video: an ML token (fixed prefix) or a dashboard admin. */
export type Uploader =
  | { kind: 'ml'; prefix: string; tokenId: string }
  | { kind: 'user'; principal: Principal };

export const ROLES_KEY = 'roles';
/** Restrict a dashboard route to these roles (checked by DashboardAuthGuard). */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Principal => ctx.switchToHttp().getRequest().user,
);

export const CurrentUploader = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Uploader => ctx.switchToHttp().getRequest().uploader,
);

export function isSuper(p: Principal) {
  return p.role === 'superadmin';
}

/**
 * Which prefix a request may read. Superadmin: the requested one, or null = all.
 * Admin/user: always their own; asking for another one is forbidden.
 */
export function scopeFor(p: Principal, requested?: string | null): string | null {
  const want = (requested || '').trim();
  if (isSuper(p)) return want || null;
  if (!p.prefix) throw new ForbiddenException('Your account has no folder assigned');
  if (want && want !== p.prefix) throw new ForbiddenException('No access to this folder');
  return p.prefix;
}

/** Throw 404 (not 403, to avoid revealing other clients' ids) when out of scope. */
export function assertInScope(p: Principal, prefix: string | undefined | null) {
  if (isSuper(p)) return;
  if (!p.prefix || (prefix || '') !== p.prefix) throw new NotFoundException('Not found');
}

export function permissions(p: Principal) {
  const superadmin = isSuper(p);
  const admin = p.role === 'admin';
  return {
    viewAllPrefixes: superadmin,
    managePrefixes: superadmin,
    manageUsers: superadmin || admin,
    createAdmins: superadmin,
    upload: superadmin || admin,
    delete: superadmin || admin,
    download: true,
    viewTokens: superadmin || admin,
    manageTokens: superadmin,
    runJobs: superadmin,
  };
}
