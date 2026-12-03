import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VideoRecord, VideoRecordSchema } from './schemas/video.schema';
import { VideosController } from './videos.controller';
import { VideosService } from './videos.service';
import { MlTokenGuard } from './ml-token.guard';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: VideoRecord.name, schema: VideoRecordSchema },
    ]),
  ],
  controllers: [VideosController],
  providers: [VideosService, MlTokenGuard],
})
export class VideosModule {}
