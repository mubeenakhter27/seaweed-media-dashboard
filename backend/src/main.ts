import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from 'nestjs-pino';
import { json, raw, urlencoded } from 'express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { envBool } from './config/env.validation';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix('api');
  app.getHttpAdapter().getInstance().set('trust proxy', 1);
  app.use(cookieParser());
  app.enableCors({ origin: true, credentials: true });
  const maxMb = Number(process.env.MAX_FILE_SIZE_MB || 20);
  const videoPartMb = Number(process.env.VIDEO_PART_SIZE_MB || 10) + 2;
  app.use((req, res, next) => {
    const url = req.originalUrl || req.url || '';
    if (req.method === 'PUT' && url.includes('/api/videos/uploads/') && url.includes('/parts')) {
      return raw({ type: '*/*', limit: `${videoPartMb}mb` })(req, res, next);
    }
    next();
  });
  app.use(json({ limit: `${maxMb}mb` }));
  app.use(urlencoded({ extended: true, limit: `${maxMb}mb` }));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  if (envBool('API_DOCS_ENABLED', true)) {
    const config = new DocumentBuilder()
      .setTitle('Seaweed media dashboard API')
      .setDescription(
        'Multi-client media store. Each client is a folder (prefix) in one bucket. ' +
          'Roles: superadmin (all folders), admin (own folder: upload/delete/users), user (own folder: view/download). ' +
          'ML uploads use `Authorization: Bearer <folder token>` (created by the super admin under ML tokens); ' +
          'dashboard endpoints use the login cookie.',
      )
      .setVersion('2.0')
      .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'ml-token')
      .addCookieAuth('dashboard_session', { type: 'apiKey', in: 'cookie' }, 'dashboard')
      .build();
    SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config), {
      jsonDocumentUrl: 'api/docs/openapi.json',
    });
  }

  // Finish in-flight requests and stop cron jobs on SIGTERM (docker stop / redeploy).
  app.enableShutdownHooks();
  const port = Number(process.env.PORT || 3000);
  const server = await app.listen(port, '0.0.0.0');
  // Long range requests and slow ML part uploads must not be cut by Node's defaults.
  server.requestTimeout = 10 * 60 * 1000;
  server.headersTimeout = 65 * 1000;
  server.keepAliveTimeout = 61 * 1000;
  app.get(Logger).log(`API listening on ${port}`);
}

bootstrap();
