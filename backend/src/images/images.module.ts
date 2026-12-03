import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ImageRecord, ImageRecordSchema } from './schemas/image.schema';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { S3Module } from '../s3/s3.module';

@Module({
  imports: [
    S3Module,
    MongooseModule.forFeature([
      { name: ImageRecord.name, schema: ImageRecordSchema },
    ]),
  ],
  controllers: [ImagesController],
  providers: [ImagesService],
})
export class ImagesModule {}
