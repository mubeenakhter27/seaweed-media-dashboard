import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { VideosModule } from '../videos/videos.module';
import { ImagesModule } from '../images/images.module';
import { ThumbnailsModule } from '../thumbnails/thumbnails.module';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { BackupService } from '../backup/backup.service';
import { ImageRecord, ImageRecordSchema } from '../images/schemas/image.schema';
import { VideoRecord, VideoRecordSchema } from '../videos/schemas/video.schema';
import { MaintenanceService } from './maintenance.service';
import { OrphansService } from './orphans.service';
import { AdminController } from './admin.controller';

@Module({
  imports: [
    VideosModule,
    ImagesModule,
    ThumbnailsModule,
    WebhooksModule,
    MongooseModule.forFeature([
      { name: ImageRecord.name, schema: ImageRecordSchema },
      { name: VideoRecord.name, schema: VideoRecordSchema },
    ]),
  ],
  controllers: [AdminController],
  providers: [MaintenanceService, OrphansService, BackupService],
})
export class MaintenanceModule {}
