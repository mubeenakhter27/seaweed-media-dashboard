import { Request } from 'express';
import { StorageEngine } from 'multer';
import { Transform } from 'stream';
import { S3StorageService } from '../s3/s3.service';

/** Decides the folder for an upload from the request (logged-in user + ?prefix=). */
export type PrefixResolver = (req: Request) => Promise<string>;

/**
 * Multer storage engine that streams the uploaded file straight to SeaweedFS,
 * so a 20MB image never sits fully in backend memory.
 * Adds `key`, `bucket`, `size` and `prefix` to the file object.
 * When multer aborts (e.g. LIMIT_FILE_SIZE), _removeFile deletes the partial object.
 */
export class S3StreamStorage implements StorageEngine {
  constructor(
    private readonly s3: S3StorageService,
    private readonly resolvePrefix: PrefixResolver,
  ) {}

  _handleFile(
    req: Request,
    file: Express.Multer.File,
    cb: (error?: any, info?: Partial<Express.Multer.File> & Record<string, any>) => void,
  ) {
    const fail = (err: any) => {
      file.stream.resume(); // drain so busboy can finish the request
      cb(err);
    };
    this.resolvePrefix(req)
      .then((prefix) => {
        const key = this.s3.buildKey(prefix, 'images', file.originalname || 'upload.bin');
        let size = 0;
        const counter = new Transform({
          transform(chunk, _enc, done) {
            size += chunk.length;
            done(null, chunk);
          },
        });
        file.stream.on('error', (err) => counter.destroy(err));
        file.stream.pipe(counter);
        return this.s3
          .putObjectStream({
            key,
            body: counter,
            contentType: file.mimetype || 'application/octet-stream',
          })
          .then((stored) => cb(null, { key, bucket: stored.bucket, size, prefix } as any));
      })
      .catch(fail);
  }

  _removeFile(_req: Request, file: Express.Multer.File, cb: (error: Error | null) => void) {
    const key = (file as any).key;
    if (!key) return cb(null);
    this.s3
      .deleteObject(key)
      .then(() => cb(null))
      .catch((err) => cb(err));
  }
}
