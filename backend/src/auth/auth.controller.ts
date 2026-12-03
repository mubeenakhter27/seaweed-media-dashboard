import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { AuthService, SESSION_COOKIE } from './auth.service';
import { LoginDto } from './dto/login.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(dto);
    res.cookie(
      SESSION_COOKIE,
      result.token,
      this.auth.cookieOptions(isHttps(req)),
    );
    return { ok: true, username: result.username };
  }

  @Post('logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps(req),
    });
    return { ok: true };
  }

  @Get('me')
  me(@Req() req: Request) {
    const user = this.auth.verify(req.cookies?.[SESSION_COOKIE]);
    return { ok: true, username: user.username };
  }
}

function isHttps(req: Request) {
  return (
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() ===
      'https'
  );
}
