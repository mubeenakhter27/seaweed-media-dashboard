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
import { Request, Response } from 'express';
import { VideosService } from './videos.service';
import { InitVideoDto } from './dto/init-video.dto';
import { DeleteVideosDto } from './dto/delete-videos.dto';
import { MlTokenGuard } from './ml-token.guard';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { S3StorageService } from '../s3/s3.service';

@Controller('videos')
export class VideosController {
  constructor(
    private readonly videos: VideosService,
    private readonly s3: S3StorageService,
  ) {}

  @Get()
  @UseGuards(DashboardAuthGuard)
  list() {
    return this.videos.list();
  }

  @Get('play/:playToken/meta')
  async playMeta(@Param('playToken') playToken: string) {
    return this.videos.getByPlayTokenPublic(playToken);
  }

  @Get('play/:playToken')
  async playByToken(
    @Param('playToken') playToken: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const doc = await this.videos.getByPlayToken(playToken);
    if (doc.status !== 'ready') {
      res.setHeader('Retry-After', '5');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.status(425).json({
        status: doc.status,
        message: 'Video is still uploading. Use the same playUrl again when ready.',
      });
      return;
    }
    await this.streamFile(doc, req, res);
  }

  @Get(':id/file')
  // @UseGuards(DashboardAuthGuard)
  async file(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const doc = await this.videos.getReadyFile(id);
    await this.streamFile(doc, req, res);
  }

  @Get(':id')
  @UseGuards(DashboardAuthGuard)
  get(@Param('id') id: string) {
    return this.videos.get(id);
  }

  @Post('delete-many')
  @UseGuards(DashboardAuthGuard)
  deleteMany(@Body() dto: DeleteVideosDto) {
    return this.videos.abortMany(dto.ids);
  }

  @Post('uploads')
  @UseGuards(MlTokenGuard)
  init(@Body() dto: InitVideoDto) {
    return this.videos.init(dto);
  }

  @Put('uploads/:id/parts')
  @UseGuards(MlTokenGuard)
  uploadPart(
    @Param('id') id: string,
    @Query('partNumber') partNumber: string,
    @Req() req: Request,
  ) {
    const body = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(req.body || []);
    return this.videos.uploadPart(id, Number(partNumber), body);
  }

  @Post('uploads/:id/complete')
  @UseGuards(MlTokenGuard)
  complete(@Param('id') id: string) {
    return this.videos.complete(id);
  }

  @Delete(':id')
  @UseGuards(DashboardAuthGuard)
  abort(@Param('id') id: string) {
    return this.videos.abort(id);
  }

  private async streamFile(doc: any, req: Request, res: Response) {
    const head = await this.s3.headObject(doc.s3Key);
    const size = head.contentLength || doc.size;
    const contentType = doc.contentType || head.contentType || 'video/mp4';
    const rangeHeader = req.headers.range;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Range, Accept-Ranges, Content-Length',
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${(doc.originalName || doc.name).replace(/"/g, '')}"`,
    );

    if (!rangeHeader) {
      const object = await this.s3.getObjectStream(doc.s3Key);
      res.setHeader('Content-Length', size);
      object.body.pipe(res);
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
    res.setHeader(
      'Content-Range',
      `bytes ${parsed.start}-${parsed.end}/${size}`,
    );
    res.setHeader('Content-Length', parsed.end - parsed.start + 1);
    object.body.pipe(res);
  }
}

function parseBytesRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    return null;
  }
  let start = match[1] === '' ? NaN : Number(match[1]);
  let end = match[2] === '' ? NaN : Number(match[2]);
  if (Number.isNaN(start) && Number.isNaN(end)) {
    return null;
  }
  if (Number.isNaN(start)) {
    start = Math.max(size - end, 0);
    end = size - 1;
  } else if (Number.isNaN(end)) {
    end = size - 1;
  }
  if (start > end || start >= size) {
    return null;
  }
  end = Math.min(end, size - 1);
  return { start, end };
}
