import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type VideoDocument = HydratedDocument<VideoRecord>;

@Schema({ _id: false })
export class VideoPart {
  @Prop({ required: true })
  partNumber: number;

  @Prop({ required: true })
  etag: string;

  @Prop({ default: 0 })
  size: number;
}

export const VideoPartSchema = SchemaFactory.createForClass(VideoPart);

@Schema({ timestamps: true })
export class VideoRecord {
  @Prop({ required: true })
  name: string;

  @Prop({ default: '' })
  mlJobId: string;

  @Prop({ default: '' })
  originalName: string;

  @Prop({ required: true })
  s3Key: string;

  @Prop({ required: true })
  s3Bucket: string;

  @Prop({ default: 'video/mp4' })
  contentType: string;

  @Prop({ default: 0 })
  size: number;

  @Prop({ default: 0 })
  expectedSize: number;

  @Prop({ default: 'uploading' })
  status: string;

  @Prop({ default: '' })
  uploadId: string;

  @Prop({ type: [VideoPartSchema], default: [] })
  parts: VideoPart[];

  @Prop({ default: 'ml-chunked' })
  source: string;

  @Prop({ unique: true, sparse: true })
  playToken?: string;
}

export const VideoRecordSchema = SchemaFactory.createForClass(VideoRecord);
