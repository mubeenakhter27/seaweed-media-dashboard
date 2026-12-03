import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ImageDocument = HydratedDocument<ImageRecord>;

@Schema({ timestamps: true })
export class ImageRecord {
  @Prop({ required: true })
  name: string;

  @Prop({ default: '' })
  data: string;

  @Prop({ default: '' })
  originalName: string;

  @Prop({ required: true })
  s3Key: string;

  @Prop({ required: true })
  s3Bucket: string;

  @Prop({ default: 'application/octet-stream' })
  contentType: string;

  @Prop({ default: 0 })
  size: number;

  @Prop({ default: 'upload' })
  source: string;
}

export const ImageRecordSchema = SchemaFactory.createForClass(ImageRecord);
