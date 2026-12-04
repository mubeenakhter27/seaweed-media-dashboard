import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { Agent as HttpAgent } from 'http';
import { Agent as HttpsAgent } from 'https';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { MetricsService } from '../metrics/metrics.service';
import { safeFileName, trimSlashes } from '../common/paths';

export interface ObjectStream {
  body: Readable;
  contentType: string;
  contentLength: number;
  contentRange?: string;
  etag?: string;
  lastModified?: Date;
}

@Injectable()
export class S3StorageService {
  private readonly client: S3Client;
  readonly bucket: string;

  constructor(
    private readonly config: ConfigService,
    private readonly metrics: MetricsService,
  ) {
    const endpoint = this.config.get<string>('S3_ENDPOINT');
    const region = this.config.get<string>('S3_REGION') || 'us-east-1';
    const forcePathStyle =
      (this.config.get<string>('S3_FORCE_PATH_STYLE') || 'true').toLowerCase() ===
      'true';
    const maxSockets = Number(this.config.get<string>('S3_MAX_SOCKETS') || 200);

    this.bucket = this.config.get<string>('S3_BUCKET') || '';

    this.client = new S3Client({
      region,
      endpoint,
      forcePathStyle,
      maxAttempts: 2,
      requestHandler: new NodeHttpHandler({
        connectionTimeout: 8_000,
        requestTimeout: 60_000,
        socketTimeout: 60_000,
        // Keep-alive pool sized for many parallel video streams.
        httpAgent: new HttpAgent({ keepAlive: true, maxSockets }),
        httpsAgent: new HttpsAgent({ keepAlive: true, maxSockets }),
      }),
      credentials: {
        accessKeyId: this.config.get<string>('S3_ACCESS_KEY') || '',
        secretAccessKey: this.config.get<string>('S3_SECRET_KEY') || '',
      },
    });
  }

  private async send<T>(command: any): Promise<T> {
    const name = String(command?.constructor?.name || 'Command').replace(
      /Command$/,
      '',
    );
    try {
      return await this.metrics.time(
        this.metrics.s3Duration,
        { command: name },
        () => this.client.send(command) as Promise<T>,
      );
    } catch (err: any) {
      throw mapS3Error(err);
    }
  }

  /** e.g. buildKey('client-a', 'images', 'cat.png') -> client-a/images/<uuid>-cat.png */
  buildKey(prefix: string, folder: string, originalName: string) {
    const path = [trimSlashes(prefix), trimSlashes(folder)].filter(Boolean).join('/');
    return `${path}/${randomUUID()}-${safeFileName(originalName)}`;
  }

  async putObject(params: {
    key: string;
    body: Buffer;
    contentType: string;
    cacheControl?: string;
    bucket?: string;
  }) {
    const bucket = params.bucket || this.bucket;
    await this.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: params.key,
        Body: params.body,
        ContentType: params.contentType,
        CacheControl: params.cacheControl,
      }),
    );
    return { bucket, key: params.key };
  }

  /** Stream a body of unknown length to S3 without buffering it all in memory. */
  async putObjectStream(params: {
    key: string;
    body: Readable;
    contentType: string;
    bucket?: string;
  }) {
    const bucket = params.bucket || this.bucket;
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: bucket,
        Key: params.key,
        Body: params.body,
        ContentType: params.contentType,
      },
      queueSize: 2,
      partSize: 8 * 1024 * 1024,
      leavePartsOnError: false,
    });
    try {
      await this.metrics.time(
        this.metrics.s3Duration,
        { command: 'UploadStream' },
        () => upload.done(),
      );
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      throw mapS3Error(err);
    }
    return { bucket, key: params.key };
  }

  async getObjectStream(
    key: string,
    range?: string,
    bucket?: string,
  ): Promise<ObjectStream> {
    const res = await this.send<any>(
      new GetObjectCommand({
        Bucket: bucket || this.bucket,
        Key: key,
        Range: range,
      }),
    );
    return {
      body: res.Body as Readable,
      contentType: res.ContentType || 'application/octet-stream',
      contentLength: Number(res.ContentLength || 0),
      contentRange: res.ContentRange,
      etag: res.ETag,
      lastModified: res.LastModified,
    };
  }

  async getObjectBuffer(key: string) {
    const res = await this.send<any>(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const bytes = await res.Body?.transformToByteArray();
    return bytes ? Buffer.from(bytes) : Buffer.alloc(0);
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
      etag: res.ETag as string | undefined,
    };
  }

  /** HEAD that returns null instead of throwing when the object does not exist. */
  async statObject(key: string) {
    try {
      return await this.headObject(key);
    } catch (err: any) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async headBucket() {
    await this.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  /** Presigned GET on the internal endpoint (used by ffmpeg inside the backend). */
  async presignGet(key: string, expiresIn = 600) {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn },
    );
  }

  async *listObjects(prefix: string, bucket?: string) {
    let token: string | undefined;
    do {
      const res = await this.send<any>(
        new ListObjectsV2Command({
          Bucket: bucket || this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
          MaxKeys: 1000,
        }),
      );
      yield (res.Contents || []).map((o: any) => ({
        key: String(o.Key),
        size: Number(o.Size || 0),
        lastModified: o.LastModified ? new Date(o.LastModified) : new Date(0),
      })) as { key: string; size: number; lastModified: Date }[];
      token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);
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
      throw new BadGatewayException('SeaweedFS did not return a multipart upload id');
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
    const res = await this.send<any>(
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
    return { etag: (res?.ETag as string) || '' };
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

  /** Delete one object. A missing object counts as already deleted. */
  async deleteObject(key: string, bucket?: string) {
    try {
      await this.send(
        new DeleteObjectCommand({
          Bucket: bucket || this.bucket,
          Key: key,
        }),
      );
    } catch (err: any) {
      if (!isNotFound(err)) throw err;
    }
  }

  /** Batch delete (up to 1000 per request). Returns keys that failed. */
  async deleteObjects(keys: string[], bucket?: string) {
    const failed: string[] = [];
    for (let i = 0; i < keys.length; i += 1000) {
      const chunk = keys.slice(i, i + 1000);
      const res = await this.send<any>(
        new DeleteObjectsCommand({
          Bucket: bucket || this.bucket,
          Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      for (const e of res?.Errors || []) {
        if (!/NoSuchKey/i.test(String(e.Code))) failed.push(String(e.Key));
      }
    }
    return failed;
  }
}

export function s3Code(err: any) {
  return String(err?.s3Code || err?.Code || err?.name || '');
}

export function isNotFound(err: any) {
  const status = err?.$metadata?.httpStatusCode ?? err?.s3Status;
  return status === 404 || /NoSuchKey|NotFound/i.test(s3Code(err));
}

/** Convert an SDK error into an HTTP exception, keeping the S3 code on `s3Code`. */
function mapS3Error(err: any): Error {
  if (err instanceof HttpException) return err;
  const code = String(err?.Code || err?.name || '');
  const status = err?.$metadata?.httpStatusCode;
  const message = String(err?.message || err || 'SeaweedFS request failed');
  const text = `${code} ${message}`;
  let mapped: HttpException;
  if (/timeout|timed out|TimeoutError|ECONNRESET|ETIMEDOUT|ECONNREFUSED/i.test(text)) {
    mapped = new GatewayTimeoutException(
      'SeaweedFS timed out. Retry INIT; do not wait indefinitely.',
    );
  } else if (/NoSuchUpload/i.test(text)) {
    mapped = new NotFoundException(
      'Upload session expired on SeaweedFS. Call INIT again and use the new id.',
    );
  } else if (/EntityTooSmall|EntityTooLarge|InvalidPart/i.test(text)) {
    mapped = new BadRequestException(
      `${code || 'S3'}: ${message}. Each part except the last must be at least 5MB — buffer live chunks, then send the small last part on complete.`,
    );
  } else if (/NoSuchBucket|NoSuchKey|NotFound/i.test(code) || status === 404) {
    mapped = new NotFoundException(`SeaweedFS: ${code || 'NotFound'} ${message}`);
  } else {
    mapped = new BadGatewayException(`SeaweedFS: ${code || 'Error'} ${message}`);
  }
  Object.assign(mapped, { s3Code: code, s3Status: status });
  return mapped;
}
