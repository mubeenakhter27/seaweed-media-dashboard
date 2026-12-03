import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';

@Injectable()
export class MlTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const expected = (process.env.ML_API_TOKEN || '').trim();
    if (!expected) {
      throw new UnauthorizedException('ML_API_TOKEN is not configured');
    }
    const req = context.switchToHttp().getRequest();
    const header = String(req.headers.authorization || '');
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const alt = String(req.headers['x-ml-token'] || '').trim();
    if (matches(bearer, expected) || matches(alt, expected)) {
      return true;
    }
    throw new UnauthorizedException('Missing or invalid ML API token');
  }
}

function matches(given: string, expected: string) {
  if (!given || given.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
