import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type VideoDocument = HydratedDocument<VideoRecord>;

/**
 * uploading  -> parts are being received
 * completing -> CompleteMultipartUpload in progress (short-lived)
 * ready      -> playable
 * expired    -> abandoned upload, aborted by the cleanup job
 * deleting   -> delete started; the cleanup job retries if it was interrupted
 */
export const VIDEO_STATUSES = [
  'uploading',
  'completing',
  'ready',
  'expired',
  'deleting',
] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export type ThumbStatus = 'pending' | 'processing' | 'ready' | 'failed' | 'skipped';
export type WebhookStatus = 'none' | 'pending' | 'sent' | 'failed';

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

  /** Client folder (first segment of s3Key). Every query is scoped by it. */
  @Prop({ default: '' })
  prefix: string;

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

  /** Last time a part arrived; used to expire abandoned uploads. */
  @Prop()
  lastActivityAt?: Date;

  @Prop()
  completingAt?: Date;

  @Prop()
  readyAt?: Date;

  /** ETag of the final object, for HTTP caching. */
  @Prop()
  etag?: string;

  @Prop()
  deletingAt?: Date;

  // Thumbnails
  @Prop()
  thumbKey?: string;

  @Prop()
  thumbStatus?: ThumbStatus;

  @Prop({ default: 0 })
  thumbAttempts?: number;

  @Prop()
  thumbClaimedAt?: Date;

  // Webhook on ready
  @Prop()
  callbackUrl?: string;

  @Prop({ default: 'none' })
  webhookStatus?: WebhookStatus;

  @Prop({ default: 0 })
  webhookAttempts?: number;

  @Prop()
  webhookNextAt?: Date;

  @Prop()
  webhookLastError?: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const VideoRecordSchema = SchemaFactory.createForClass(VideoRecord);

VideoRecordSchema.index({ createdAt: -1, _id: -1 });
VideoRecordSchema.index({ prefix: 1, createdAt: -1, _id: -1 });
VideoRecordSchema.index({ status: 1, lastActivityAt: 1 });
VideoRecordSchema.index({ mlJobId: 1, createdAt: -1 });
VideoRecordSchema.index({ s3Key: 1 });
VideoRecordSchema.index({ thumbKey: 1 }, { sparse: true });
VideoRecordSchema.index({ status: 1, thumbStatus: 1 });
VideoRecordSchema.index({ webhookStatus: 1, webhookNextAt: 1 });
