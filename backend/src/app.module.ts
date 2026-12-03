import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from './auth/auth.module';
import { ImagesModule } from './images/images.module';
import { VideosModule } from './videos/videos.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>('MONGODB_URI') || 'mongodb://mongo:27017/seaweed',
      }),
    }),
    AuthModule,
    ImagesModule,
    VideosModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
