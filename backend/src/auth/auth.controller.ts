import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { Request, Response } from 'express';
import { AuthService, SESSION_COOKIE } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { DashboardAuthGuard } from './dashboard-auth.guard';
import { CurrentUser, Principal, permissions } from '../tenancy/principal';
import { UsersService } from '../tenancy/users.service';

export class ChangePasswordDto {
  @IsString()
  currentPassword: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  newPassword: string;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly users: UsersService,
  ) {}

  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(dto);
    res.cookie(SESSION_COOKIE, result.token, this.auth.cookieOptions(isHttps(req)));
    return this.describe(result.user);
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
  @UseGuards(DashboardAuthGuard)
  @ApiCookieAuth('dashboard')
  @ApiOperation({ summary: 'Current user, role, folder and what the UI may show' })
  me(@CurrentUser() user: Principal) {
    return this.describe(user);
  }

  @Post('password')
  @UseGuards(DashboardAuthGuard)
  @ApiCookieAuth('dashboard')
  @ApiOperation({ summary: 'Change your own password (other sessions are signed out)' })
  async changePassword(
    @CurrentUser() user: Principal,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const updated = await this.users.changeOwnPassword(user, dto.currentPassword, dto.newPassword);
    // Keep this browser signed in with a fresh session.
    res.cookie(SESSION_COOKIE, this.auth.sign(updated), this.auth.cookieOptions(isHttps(req)));
    return { ok: true };
  }

  private describe(user: Principal) {
    return {
      ok: true,
      id: user.id,
      username: user.username,
      role: user.role,
      prefix: user.prefix || null,
      permissions: permissions(user),
    };
  }
}

function isHttps(req: Request) {
  return (
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  );
}
