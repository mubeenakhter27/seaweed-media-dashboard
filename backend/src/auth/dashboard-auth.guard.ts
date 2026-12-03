import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AuthService, SESSION_COOKIE } from './auth.service';

@Injectable()
export class DashboardAuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const token = req.cookies?.[SESSION_COOKIE];
    this.auth.verify(token);
    return true;
  }
}
