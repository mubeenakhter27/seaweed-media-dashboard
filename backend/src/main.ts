import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { json, raw, urlencoded } from 'express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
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
  const port = Number(process.env.PORT || 3000);
  await app.listen(port, '0.0.0.0');
  console.log(`API listening on ${port}`);
}

bootstrap();
