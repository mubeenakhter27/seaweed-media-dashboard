import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { VideosService } from './videos.service';
import { InitVideoDto } from './dto/init-video.dto';
import { DeleteManyDto } from './dto/delete-videos.dto';
import { UploadAuthGuard } from './ml-token.guard';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { S3StorageService } from '../s3/s3.service';
import { VideoListQueryDto } from '../common/listing';
import {
  CurrentUploader,
  CurrentUser,
  Principal,
  Roles,
  Uploader,
  scopeFor,
} from '../tenancy/principal';
import {
  contentDisposition,
  etagMatches,
  parseBytesRange,
  pipeStream,
} from '../common/http';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videos: VideosService,
    private readonly s3: S3StorageService,
  ) {}

  @Get()
  @UseGuards(DashboardAuthGuard)
  @ApiCookieAuth('dashboard')
  @ApiOperation({
    summary:
      'List videos in your folder (super admin: all folders, or ?prefix=). Newest first, paginated, filterable.',
  })
  list(@CurrentUser() user: Principal, @Query() query: VideoListQueryDto) {
    return this.videos.list(query, scopeFor(user, query.prefix));
  }

  @Get('play/:playToken/meta')
  @ApiOperation({ summary: 'Public metadata for a play link' })
  async playMeta(@Param('playToken') playToken: string) {
    return this.videos.getByPlayTokenPublic(playToken);
  }

  @Get('play/:playToken')
  @ApiOperation({
    summary: 'Public playback URL (supports Range). 425 while uploading, 410 if the upload expired.',
  })
  async playByToken(
    @Param('playToken') playToken: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const doc = await this.videos.getByPlayToken(playToken);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (doc.status === 'expired') {
      res.status(410).json({ status: doc.status, message: 'Upload was abandoned and expired.' });
      return;
    }
    if (doc.status !== 'ready') {
      res.setHeader('Retry-After', '5');
      res.setHeader('Cache-Control', 'no-store');
      res.status(425).json({
        status: doc.status,
        message: 'Video is still uploading. Use the same playUrl again when ready.',
      });
      return;
    }
    await this.streamFile(doc, req, res, 'public, max-age=86400');
  }

  @Get(':id/file')
  // Left open on purpose: older records without a playToken use this URL as playUrl.
  // Locking it down is part of the deferred security phase.
  // @UseGuards(DashboardAuthGuard)
  @ApiOperation({ summary: 'Stream a ready video by id (legacy playUrl for old records)' })
  async file(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const doc = await this.videos.getReadyFile(id);
    await this.streamFile(doc, req, res, 'private, max-age=86400');
  }

  @Get(':id/thumb')
  @UseGuards(DashboardAuthGuard)
  @ApiCookieAuth('dashboard')
  @ApiOperation({ summary: 'Poster thumbnail (JPEG, 320px)' })
  async thumb(
    @CurrentUser() user: Principal,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const doc = await this.videos.getThumb(id, user);
    const etag = `"vthumb-${doc._id}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.status(304).end();
      return;
    }
    const object = await this.s3.getObjectStream(doc.thumbKey!);
    res.setHeader('Content-Type', object.contentType || 'image/jpeg');
    if (object.contentLength) res.setHeader('Content-Length', object.contentLength);
    pipeStream(object.body, res);
  }

  @Get(':id')
  @UseGuards(DashboardAuthGuard)
  @ApiCookieAuth('dashboard')
  get(@CurrentUser() user: Principal, @Param('id') id: string) {
    return this.videos.get(id, user);
  }

  @Post('delete-many')
  @UseGuards(DashboardAuthGuard)
  @Roles('superadmin', 'admin')
  @ApiCookieAuth('dashboard')
  @ApiOperation({ summary: 'Delete several videos in your folder (admins)' })
  deleteMany(@CurrentUser() user: Principal, @Body() dto: DeleteManyDto) {
    return this.videos.removeMany(dto.ids, user);
  }

  @Post('uploads')
  @UseGuards(UploadAuthGuard)
  @ApiBearerAuth('ml-token')
  @ApiCookieAuth('dashboard')
  @ApiOperation({
    summary:
      "INIT a chunked upload. Returns id and playUrl immediately. ML tokens upload into the token's folder.",
  })
  init(@CurrentUploader() uploader: Uploader, @Body() dto: InitVideoDto) {
    return this.videos.init(dto, uploader);
  }

  @Put('uploads/:id/parts')
  @UseGuards(UploadAuthGuard)
  @ApiBearerAuth('ml-token')
  @ApiCookieAuth('dashboard')
  @ApiOperation({
    summary:
      'Upload one part (raw bytes). Every part except the last must be >= 5MB. Parts may be sent in parallel and retried.',
  })
  @ApiConsumes('application/octet-stream')
  @ApiQuery({ name: 'partNumber', type: Number, example: 1 })
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  uploadPart(
    @CurrentUploader() uploader: Uploader,
    @Param('id') id: string,
    @Query('partNumber') partNumber: string,
    @Req() req: Request,
  ) {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || []);
    return this.videos.uploadPart(id, Number(partNumber), body, uploader);
  }

  @Post('uploads/:id/complete')
  @UseGuards(UploadAuthGuard)
  @ApiBearerAuth('ml-token')
  @ApiCookieAuth('dashboard')
  @ApiOperation({
    summary: 'Finish the upload. Safe to retry: returns 200 if already complete.',
  })
  @ApiResponse({ status: 409, description: 'Completion already in progress; retry shortly' })
  complete(@CurrentUploader() uploader: Uploader, @Param('id') id: string) {
    return this.videos.complete(id, uploader);
  }

  @Delete(':id')
  @UseGuards(DashboardAuthGuard)
  @Roles('superadmin', 'admin')
  @ApiCookieAuth('dashboard')
  abort(@CurrentUser() user: Principal, @Param('id') id: string) {
    return this.videos.remove(id, user);
  }

  private async streamFile(doc: any, req: Request, res: Response, cacheControl: string) {
    // Size is stored at completion; only fall back to HEAD for very old records.
    let size = doc.size;
    let headType = '';
    if (!size) {
      const head = await this.s3.headObject(doc.s3Key);
      size = head.contentLength;
      headType = head.contentType;
    }
    const contentType = doc.contentType || headType || 'video/mp4';
    // Objects never change once ready, so the record id is a stable validator.
    const etag = `"v-${doc._id}"`;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Range, Accept-Ranges, Content-Length, ETag',
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('ETag', etag);
    if (doc.readyAt || doc.updatedAt) {
      res.setHeader('Last-Modified', new Date(doc.readyAt || doc.updatedAt).toUTCString());
    }
    // ?download=1 makes the browser save the file instead of playing it.
    res.setHeader(
      'Content-Disposition',
      contentDisposition(req.query.download ? 'attachment' : 'inline', doc.originalName || doc.name),
    );

    const rangeHeader = req.headers.range;
    if (!rangeHeader) {
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.status(304).end();
        return;
      }
      if (req.method === 'HEAD') {
        res.setHeader('Content-Length', size);
        res.end();
        return;
      }
      const object = await this.s3.getObjectStream(doc.s3Key);
      res.setHeader('Content-Length', size);
      pipeStream(object.body, res);
      return;
    }

    const parsed = parseBytesRange(String(rangeHeader), size);
    if (!parsed) {
      res.setHeader('Content-Range', `bytes */${size}`);
      res.status(416).end();
      return;
    }

    const object = await this.s3.getObjectStream(
      doc.s3Key,
      `bytes=${parsed.start}-${parsed.end}`,
    );
    res.status(206);
    res.setHeader('Content-Range', `bytes ${parsed.start}-${parsed.end}/${size}`);
    res.setHeader('Content-Length', parsed.end - parsed.start + 1);
    pipeStream(object.body, res);
  }
}

