import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VideoRecord, VideoRecordSchema } from './schemas/video.schema';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { MlTokenGuard } from './ml-token.guard';
import { ThumbnailsModule } from '../thumbnails/thumbnails.module';
import { WebhooksModule } from '../webhooks/webhooks.module';

@Module({
  imports: [
    ThumbnailsModule,
    WebhooksModule,
    MongooseModule.forFeature([{ name: VideoRecord.name, schema: VideoRecordSchema }]),
  ],
  controllers: [VideosController],
  providers: [VideosService, MlTokenGuard],
  exports: [VideosService],
})
export class VideosModule {}
