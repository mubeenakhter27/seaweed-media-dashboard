import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { MetricsService } from './metrics.service';

/** Records request duration, labelled by the matched route pattern (not the raw URL). */
@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction) {
    const end = this.metrics.httpDuration.startTimer();
    res.on('finish', () => {
      const route = (req as any).route?.path
        ? `${req.baseUrl || ''}${(req as any).route.path}`
        : 'unmatched';
      if (route.endsWith('/metrics')) return;
      end({ method: req.method, route, status: String(res.statusCode) });
    });
    next();
  }
}
