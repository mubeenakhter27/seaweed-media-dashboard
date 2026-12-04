import {
  Controller,
  Get,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { timingSafeEqual } from 'crypto';
import { MetricsService } from './metrics.service';

@ApiExcludeController()
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  /** Prometheus scrape endpoint. If METRICS_TOKEN is set, a Bearer token is required. */
  @Get()
  async scrape(@Req() req: Request, @Res() res: Response) {
    const expected = (process.env.METRICS_TOKEN || '').trim();
    if (expected) {
      const header = String(req.headers.authorization || '');
      const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const ok =
        given.length === expected.length &&
        timingSafeEqual(Buffer.from(given), Buffer.from(expected));
      if (!ok) throw new UnauthorizedException('Invalid metrics token');
    }
    res.setHeader('Content-Type', this.metrics.registry.contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.send(await this.metrics.registry.metrics());
  }
}
