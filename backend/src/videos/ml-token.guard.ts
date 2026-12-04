import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { TokensService } from '../tenancy/tokens.service';
import { AuthService, SESSION_COOKIE } from '../auth/auth.service';
import { Uploader } from '../tenancy/principal';

/**
 * Video upload endpoints accept either:
 *  - an ML token (Authorization: Bearer <token> or X-ML-Token), which fixes the folder, or
 *  - a dashboard login with role superadmin/admin (browser uploads from the dashboard).
 * Sets req.uploader.
 */
@Injectable()
export class UploadAuthGuard implements CanActivate {
  constructor(
    private readonly tokens: TokensService,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const header = String(req.headers.authorization || '');
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const alt = String(req.headers['x-ml-token'] || '').trim();
    const raw = bearer || alt;

    let uploader: Uploader;
    if (raw || !req.cookies?.[SESSION_COOKIE]) {
      const token = await this.tokens.verify(raw);
      uploader = { kind: 'ml', prefix: token.prefix, tokenId: token.tokenId };
    } else {
      const principal = await this.auth.verify(req.cookies[SESSION_COOKIE]);
      if (principal.role === 'user') {
        throw new ForbiddenException('Viewers cannot upload');
      }
      req.user = principal;
      uploader = { kind: 'user', principal };
    }
    req.uploader = uploader;
    return true;
  }
}

/** @deprecated kept so older imports still compile; use UploadAuthGuard. */
export const MlTokenGuard = UploadAuthGuard;
