import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import { UsersService, CachedUser } from '../tenancy/users.service';
import { Principal } from '../tenancy/principal';
import { LoginDto } from './dto/login.dto';

export const SESSION_COOKIE = 'dashboard_session';
const SESSION_DAYS = 7;

@Injectable()
export class AuthService {
  constructor(
    private readonly config: ConfigService,
    private readonly users: UsersService,
  ) {}

  async login(dto: LoginDto) {
    const user = await this.users.verifyLogin(dto.username, dto.password);
    return { user: this.toPrincipal(user), token: this.sign(user) };
  }

  sign(user: CachedUser) {
    return jwt.sign({ sub: user.id, v: user.tokenVersion }, this.jwtSecret(), {
      expiresIn: `${SESSION_DAYS}d`,
    });
  }

  /**
   * Verify the session cookie. The JWT check is local; the user record comes from a
   * 30s cache, so a disabled user or changed password ends the session quickly
   * without a MongoDB query on every request.
   */
  async verify(token: string | undefined): Promise<Principal> {
    if (!token) throw new UnauthorizedException('Not logged in');
    let payload: { sub?: string; v?: number };
    try {
      payload = jwt.verify(token, this.jwtSecret()) as any;
    } catch {
      throw new UnauthorizedException('Session expired. Please log in again.');
    }
    let user = payload.sub ? await this.users.findForSession(payload.sub) : null;
    // Versions only grow: a token newer than the cached record means another replica
    // changed the user moments ago (password change, re-login), so re-read it once.
    if (user && payload.sub && (payload.v ?? 0) > user.tokenVersion) {
      user = await this.users.findForSession(payload.sub, true);
    }
    if (!user || user.disabled || (payload.v ?? 0) !== user.tokenVersion) {
      throw new UnauthorizedException('Session expired. Please log in again.');
    }
    return this.toPrincipal(user);
  }

  toPrincipal(user: CachedUser): Principal {
    return { id: user.id, username: user.username, role: user.role, prefix: user.prefix };
  }

  cookieOptions(secure: boolean) {
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure,
      path: '/',
      maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    };
  }

  private jwtSecret() {
    const secret = (this.config.get<string>('JWT_SECRET') || '').trim();
    if (!secret) throw new UnauthorizedException('JWT_SECRET is not configured');
    return secret;
  }
}
