import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { AuthModule } from './auth/auth.module';
import { ImagesModule } from './images/images.module';
import { VideosModule } from './videos/videos.module';
import { HealthController } from './health.controller';
import { validateEnv } from './config/env.validation';
import { MetricsModule } from './metrics/metrics.module';
import { HttpMetricsMiddleware } from './metrics/metrics.middleware';
import { JobsModule } from './jobs/jobs.module';
import { S3Module } from './s3/s3.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { DownloadsModule } from './downloads/downloads.module';
import { TenancyModule } from './tenancy/tenancy.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL || 'info',
        // Reuse an incoming X-Request-Id (e.g. from Caddy or the ML client) or create one,
        // and echo it back so a client error can be matched to server logs.
        genReqId: (req, res) => {
          const incoming = String(req.headers['x-request-id'] || '').slice(0, 100);
          const id = /^[\w.\-:]+$/.test(incoming) ? incoming : randomUUID();
          res.setHeader('X-Request-Id', id);
          return id;
        },
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-ml-token"]',
            'res.headers["set-cookie"]',
          ],
          censor: '[redacted]',
        },
        serializers: {
          req: (req) => ({ id: req.id, method: req.method, url: req.url }),
          res: (res) => ({ statusCode: res.statusCode }),
        },
        customLogLevel: (_req, res, err) =>
          err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        autoLogging: {
          ignore: (req) => /^\/api\/(health|metrics)/.test(req.url || ''),
        },
      },
    }),
    ScheduleModule.forRoot(),
    MetricsModule,
    JobsModule,
    S3Module,
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>('MONGODB_URI') || 'mongodb://mongo:27017/seaweed',
        serverSelectionTimeoutMS: 10_000,
        maxPoolSize: 50,
      }),
    }),
    TenancyModule,
    AuthModule,
    ImagesModule,
    VideosModule,
    MaintenanceModule,
    DownloadsModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(HttpMetricsMiddleware).forRoutes('*');
  }
}
