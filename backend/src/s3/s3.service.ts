import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';

@Injectable()
export class S3StorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly prefix: string;

  constructor(private readonly config: ConfigService) {
    const endpoint = this.config.get<string>('S3_ENDPOINT');
    const region = this.config.get<string>('S3_REGION') || 'us-east-1';
    const forcePathStyle =
      (this.config.get<string>('S3_FORCE_PATH_STYLE') || 'true').toLowerCase() ===
      'true';

    this.bucket = this.config.get<string>('S3_BUCKET') || '';
    this.prefix = (this.config.get<string>('S3_PREFIX') || 'uploads').replace(
      /^\/+|\/+$/g,
      '',
    );

    this.client = new S3Client({
      region,
      endpoint,
      forcePathStyle,
      credentials: {
        accessKeyId: this.config.get<string>('S3_ACCESS_KEY') || '',
        secretAccessKey: this.config.get<string>('S3_SECRET_KEY') || '',
      },
    });
  }

  buildKey(originalName: string) {
    const safe = originalName.replace(/[^\w.\-]+/g, '_');
    return `${this.prefix}/${randomUUID()}-${safe}`;
  }

  async putObject(params: {
    key: string;
    body: Buffer;
    contentType: string;
  }) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: params.key,
        Body: params.body,
        ContentType: params.contentType,
      }),
    );
    return { bucket: this.bucket, key: params.key };
  }

  async getObject(key: string) {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
    const bytes = await res.Body?.transformToByteArray();
    return {
      body: bytes ? Buffer.from(bytes) : Buffer.alloc(0),
      contentType: res.ContentType || 'application/octet-stream',
    };
  }

  async headObject(key: string) {
    const res = await this.client.send(
      new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
    return {
      contentLength: Number(res.ContentLength || 0),
      contentType: res.ContentType || 'application/octet-stream',
    };
  }

  async getObjectStream(key: string, range?: string) {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Range: range,
      }),
    );
    return {
      body: res.Body as Readable,
      contentType: res.ContentType || 'application/octet-stream',
      contentLength: Number(res.ContentLength || 0),
      contentRange: res.ContentRange,
    };
  }

  async createMultipart(params: { key: string; contentType: string }) {
    const res = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.key,
        ContentType: params.contentType,
      }),
    );
    if (!res.UploadId) {
      throw new Error('SeaweedFS did not return a multipart upload id');
    }
    return { bucket: this.bucket, key: params.key, uploadId: res.UploadId };
  }

  async uploadPart(params: {
    key: string;
    uploadId: string;
    partNumber: number;
    body: Buffer;
  }) {
    const res = await this.client.send(
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: params.key,
        UploadId: params.uploadId,
        PartNumber: params.partNumber,
        Body: params.body,
      }),
    );
    return { etag: res.ETag || '' };
  }

  async completeMultipart(params: {
    key: string;
    uploadId: string;
    parts: { partNumber: number; etag: string }[];
  }) {
    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.key,
        UploadId: params.uploadId,
        MultipartUpload: {
          Parts: params.parts
            .slice()
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((part) => ({
              ETag: part.etag,
              PartNumber: part.partNumber,
            })),
        },
      }),
    );
  }

  async abortMultipart(params: { key: string; uploadId: string }) {
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.key,
        UploadId: params.uploadId,
      }),
    );
  }

  async deleteObject(key: string) {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }
}
