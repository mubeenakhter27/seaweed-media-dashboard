import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ImageRecord, ImageRecordSchema } from '../images/schemas/image.schema';
import { VideoRecord, VideoRecordSchema } from '../videos/schemas/video.schema';
import { ThumbnailsService } from './thumbnails.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ImageRecord.name, schema: ImageRecordSchema },
      { name: VideoRecord.name, schema: VideoRecordSchema },
    ]),
  ],
  providers: [ThumbnailsService],
  exports: [ThumbnailsService],
})
export class ThumbnailsModule {}
