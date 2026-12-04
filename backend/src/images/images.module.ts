import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MulterModule } from '@nestjs/platform-express';
import { ImageRecord, ImageRecordSchema } from './schemas/image.schema';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { S3StorageService } from '../s3/s3.service';
import { S3StreamStorage } from './s3-stream.storage';
import { ThumbnailsModule } from '../thumbnails/thumbnails.module';
import { maxImageBytes } from '../config/env.validation';
import { PrefixesService } from '../tenancy/prefixes.service';

@Module({
  imports: [
    ThumbnailsModule,
    MongooseModule.forFeature([{ name: ImageRecord.name, schema: ImageRecordSchema }]),
    MulterModule.registerAsync({
      inject: [S3StorageService, PrefixesService],
      useFactory: (s3: S3StorageService, prefixes: PrefixesService) => ({
        // req.user is set by DashboardAuthGuard, which runs before the upload interceptor.
        storage: new S3StreamStorage(s3, (req: any) =>
          prefixes.resolveUploadPrefix(req.user, String(req.query?.prefix || '')),
        ),
        limits: { fileSize: maxImageBytes(), files: 1 },
      }),
    }),
  ],
  controllers: [ImagesController],
  providers: [ImagesService],
  exports: [ImagesService],
})
export class ImagesModule {}
