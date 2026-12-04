import { Controller, Get, Res } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Connection } from 'mongoose';
import { S3StorageService } from './s3/s3.service';

function withTimeout<T>(p: Promise<T>, ms: number) {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms)),
  ]);
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly s3: S3StorageService,
  ) {}

  /** Liveness: the process is up. Used by Docker and Caddy; never touches dependencies. */
  @Get()
  @ApiOperation({ summary: 'Liveness (process is up)' })
  ok() {
    return { ok: true };
  }

  /** Readiness: MongoDB and SeaweedFS both answer. 503 otherwise. */
  @Get('ready')
  @ApiOperation({ summary: 'Readiness (MongoDB + SeaweedFS reachable)' })
  async ready(@Res() res: Response) {
    const check = async (fn: () => Promise<unknown>) => {
      const started = Date.now();
      try {
        await withTimeout(fn(), 3000);
        return { ok: true, ms: Date.now() - started };
      } catch (err: any) {
        return { ok: false, ms: Date.now() - started, error: String(err?.message || err) };
      }
    };
    const [mongo, s3] = await Promise.all([
      check(() => this.connection.db!.admin().ping()),
      check(() => this.s3.headBucket()),
    ]);
    const ok = mongo.ok && s3.ok;
    res.status(ok ? 200 : 503).json({ ok, mongo, s3 });
  }
}
