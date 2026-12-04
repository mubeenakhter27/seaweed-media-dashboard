import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { ThumbStatus } from '../../videos/schemas/video.schema';

export type ImageDocument = HydratedDocument<ImageRecord>;

@Schema({ timestamps: true })
export class ImageRecord {
  @Prop({ required: true })
  name: string;

  /** Client folder (first segment of s3Key). Every query is scoped by it. */
  @Prop({ default: '' })
  prefix: string;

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

  /** ready | deleting. Older records have no status and count as ready. */
  @Prop({ default: 'ready' })
  status?: string;

  @Prop()
  deletingAt?: Date;

  @Prop()
  thumbKey?: string;

  @Prop()
  thumbStatus?: ThumbStatus;

  @Prop({ default: 0 })
  thumbAttempts?: number;

  @Prop()
  thumbClaimedAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ImageRecordSchema = SchemaFactory.createForClass(ImageRecord);

ImageRecordSchema.index({ createdAt: -1, _id: -1 });
ImageRecordSchema.index({ prefix: 1, createdAt: -1, _id: -1 });
ImageRecordSchema.index({ s3Key: 1 });
ImageRecordSchema.index({ thumbKey: 1 }, { sparse: true });
ImageRecordSchema.index({ status: 1 });
ImageRecordSchema.index({ thumbStatus: 1 });
