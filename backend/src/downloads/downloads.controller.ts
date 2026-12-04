import {
  BadRequestException,
  Controller,
  Get,
  Logger,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ApiCookieAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { isValidObjectId, Model } from 'mongoose';
import archiver from 'archiver';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { S3StorageService } from '../s3/s3.service';
import { contentDisposition } from '../common/http';
import { safeFileName } from '../common/paths';
import { ImageRecord, ImageDocument } from '../images/schemas/image.schema';
import { VideoRecord, VideoDocument } from '../videos/schemas/video.schema';
import { CurrentUser, Principal, isSuper } from '../tenancy/principal';

const MAX_ITEMS = 200;

function parseIds(raw?: string) {
  const ids = [...new Set(String(raw || '').split(',').map((s) => s.trim()).filter(Boolean))];
  const bad = ids.find((id) => !isValidObjectId(id));
  if (bad) throw new BadRequestException(`Invalid id: ${bad}`);
  return ids;
}

@ApiTags('downloads')
@ApiCookieAuth('dashboard')
@Controller('downloads')
@UseGuards(DashboardAuthGuard)
export class DownloadsController {
  private readonly logger = new Logger(DownloadsController.name);

  constructor(
    @InjectModel(ImageRecord.name) private readonly imageModel: Model<ImageDocument>,
    @InjectModel(VideoRecord.name) private readonly videoModel: Model<VideoDocument>,
    private readonly s3: S3StorageService,
  ) {}

  @Get('zip')
  @ApiOperation({
    summary: `Download selected videos/images as one zip, streamed (max ${MAX_ITEMS} items)`,
  })
  @ApiQuery({ name: 'videos', required: false, description: 'Comma-separated video ids' })
  @ApiQuery({ name: 'images', required: false, description: 'Comma-separated image ids' })
  async zip(
    @CurrentUser() user: Principal,
    @Query('videos') videosRaw: string | undefined,
    @Query('images') imagesRaw: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const videoIds = parseIds(videosRaw);
    const imageIds = parseIds(imagesRaw);
    if (!videoIds.length && !imageIds.length) {
      throw new BadRequestException('Select at least one video or image');
    }
    if (videoIds.length + imageIds.length > MAX_ITEMS) {
      throw new BadRequestException(`At most ${MAX_ITEMS} items per zip`);
    }

    // Admins/users only ever get items from their own folder.
    const scope = isSuper(user) ? {} : { prefix: user.prefix || '__none__' };
    const [videos, images] = await Promise.all([
      videoIds.length
        ? this.videoModel.find({ _id: { $in: videoIds }, status: 'ready', ...scope }).lean()
        : [],
      imageIds.length
        ? this.imageModel
            .find({ _id: { $in: imageIds }, status: { $ne: 'deleting' }, ...scope })
            .lean()
        : [],
    ]);
    const entries = [
      ...videos.map((v: any) => ({ key: v.s3Key, name: v.originalName || v.name, folder: 'videos' })),
      ...images.map((i: any) => ({ key: i.s3Key, name: i.originalName || i.name, folder: 'images' })),
    ];
    if (!entries.length) {
      throw new BadRequestException('None of the selected items are available for download');
    }

    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `media-${stamp}.zip`));
    res.setHeader('Cache-Control', 'no-store');

    // Videos and images are already compressed: store without re-compressing (much faster).
    const archive = archiver('zip', { store: true });
    let aborted = false;
    req.on('close', () => {
      if (!res.writableFinished) {
        aborted = true;
        archive.abort();
      }
    });
    archive.on('warning', (err) => this.logger.warn(`zip warning: ${err.message}`));
    archive.on('error', (err) => {
      this.logger.error(`zip failed: ${err.message}`);
      res.destroy(err);
    });
    archive.pipe(res);

    const used = new Set<string>();
    const failed: string[] = [];
    // One SeaweedFS stream at a time: wait for each entry to finish before opening the next.
    for (const entry of entries) {
      if (aborted) return;
      const name = uniqueName(used, entry.folder, entry.name);
      try {
        const object = await this.s3.getObjectStream(entry.key);
        const done = new Promise<void>((resolve, reject) => {
          const onEntry = () => {
            archive.off('error', onError);
            resolve();
          };
          const onError = (err: Error) => {
            archive.off('entry', onEntry);
            reject(err);
          };
          archive.once('entry', onEntry);
          archive.once('error', onError);
        });
        archive.append(object.body, { name });
        await done;
      } catch (err: any) {
        if (aborted) return;
        failed.push(`${name}: ${err?.message || err}`);
      }
    }
    if (failed.length) {
      archive.append(`Some files could not be added:\n${failed.join('\n')}\n`, {
        name: 'ERRORS.txt',
      });
    }
    await archive.finalize();
  }
}

function uniqueName(used: Set<string>, folder: string, name: string) {
  const safe = safeFileName(name) || 'file';
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  let candidate = `${folder}/${safe}`;
  for (let i = 2; used.has(candidate); i += 1) {
    candidate = `${folder}/${base}-${i}${ext}`;
  }
  used.add(candidate);
  return candidate;
}
