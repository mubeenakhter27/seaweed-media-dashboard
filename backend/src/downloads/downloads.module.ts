import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ImageRecord, ImageRecordSchema } from '../images/schemas/image.schema';
import { VideoRecord, VideoRecordSchema } from '../videos/schemas/video.schema';
import { DownloadsController } from './downloads.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ImageRecord.name, schema: ImageRecordSchema },
      { name: VideoRecord.name, schema: VideoRecordSchema },
    ]),
  ],
  controllers: [DownloadsController],
})
export class DownloadsModule {}
