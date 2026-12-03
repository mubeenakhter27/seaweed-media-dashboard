import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
import { NodeHttpHandler } from '@smithy/node-http-handler';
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
      maxAttempts: 2,
      requestHandler: new NodeHttpHandler({
        connectionTimeout: 8_000,
        requestTimeout: 60_000,
        socketTimeout: 60_000,
      }),
      credentials: {
        accessKeyId: this.config.get<string>('S3_ACCESS_KEY') || '',
        secretAccessKey: this.config.get<string>('S3_SECRET_KEY') || '',
      },
    });
  }

  private async send<T>(command: any): Promise<T> {
    try {
      return (await this.client.send(command)) as T;
    } catch (err: any) {
      throw mapS3Error(err);
    }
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
    await this.send(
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
    const res = await this.send<any>(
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
    const res = await this.send<any>(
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
    const res = await this.send<any>(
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
    const res = await this.send<any>(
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
    const res = await this.send<any>(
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
    await this.send(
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
    await this.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.key,
        UploadId: params.uploadId,
      }),
    );
  }

  async deleteObject(key: string) {
    await this.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }
}

function mapS3Error(err: any): never {
  const code = String(err?.Code || err?.name || '');
  const message = String(err?.message || err || 'SeaweedFS request failed');
  const timedOut =
    /timeout|timed out|TimeoutError|ECONNRESET|ETIMEDOUT|ECONNREFUSED/i.test(
      `${code} ${message}`,
    );
  if (timedOut) {
    throw new GatewayTimeoutException(
      'SeaweedFS timed out. Retry INIT; do not wait indefinitely.',
    );
  }
  if (/NoSuchUpload/i.test(`${code} ${message}`)) {
    throw new NotFoundException(
      'Upload session expired on SeaweedFS. Call INIT again and use the new id.',
    );
  }
  if (/EntityTooSmall|EntityTooLarge|InvalidPart/i.test(`${code} ${message}`)) {
    throw new BadRequestException(
      `${code || 'S3'}: ${message}. Each part except the last must be at least 5MB — buffer live chunks, then send the small last part on complete.`,
    );
  }
  if (/NoSuchBucket|NoSuchKey|NotFound/i.test(code)) {
    throw new BadRequestException(`SeaweedFS: ${code} ${message}`);
  }
  throw new BadGatewayException(`SeaweedFS: ${code || 'Error'} ${message}`);
}
