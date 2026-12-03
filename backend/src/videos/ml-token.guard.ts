import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

@Injectable()
export class MlTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const expected = (process.env.ML_API_TOKEN || '').trim();
    if (!expected) {
      return true;
    }
    const req = context.switchToHttp().getRequest();
    const header = String(req.headers.authorization || '');
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const alt = String(req.headers['x-ml-token'] || '').trim();
    if (bearer === expected || alt === expected) {
      return true;
    }
    throw new UnauthorizedException('Missing or invalid ML API token');
  }
}
