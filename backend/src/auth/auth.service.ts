import { Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as jwt from 'jsonwebtoken';
import { timingSafeEqual } from 'crypto';
import { LoginDto } from './dto/login.dto';

export const SESSION_COOKIE = 'dashboard_session';

@Injectable()
export class AuthService implements OnModuleInit {
  private passwordHash = '';

  constructor(private readonly config: ConfigService) {}

  async onModuleInit() {
    const password = this.config.get<string>('ADMIN_PASSWORD') || '';
    this.passwordHash = await bcrypt.hash(password || randomUnavailable(), 10);
  }

  username() {
    return (this.config.get<string>('ADMIN_USERNAME') || 'admin').trim();
  }

  async login(dto: LoginDto) {
    const userOk = safeEqual(dto.username.trim(), this.username());
    const passOk = await bcrypt.compare(dto.password, this.passwordHash);
    if (!userOk || !passOk) {
      throw new UnauthorizedException('Invalid username or password');
    }
    const token = jwt.sign(
      { sub: this.username(), role: 'admin' },
      this.jwtSecret(),
      { expiresIn: '7d' },
    );
    return { username: this.username(), token };
  }

  verify(token: string | undefined) {
    if (!token) {
      throw new UnauthorizedException('Not logged in');
    }
    try {
      const payload = jwt.verify(token, this.jwtSecret()) as {
        sub: string;
      };
      return { username: payload.sub };
    } catch {
      throw new UnauthorizedException('Session expired. Please log in again.');
    }
  }

  cookieOptions(secure: boolean) {
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure,
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    };
  }

  private jwtSecret() {
    const secret = (this.config.get<string>('JWT_SECRET') || '').trim();
    if (!secret) {
      throw new UnauthorizedException('JWT_SECRET is not configured');
    }
    return secret;
  }
}

function randomUnavailable() {
  return `unavailable-${Date.now()}`;
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
