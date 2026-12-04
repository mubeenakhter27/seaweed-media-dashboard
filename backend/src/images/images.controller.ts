import {
  Body,
  Controller,
  Delete,
  Get,
  MaxFileSizeValidator,
  Param,
  ParseFilePipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { ImagesService, StreamedFile } from './images.service';
import { CreateBase64Dto } from './dto/create-base64.dto';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { DeleteManyDto } from '../videos/dto/delete-videos.dto';
import { ListQueryDto } from '../common/listing';
import { contentDisposition, etagMatches, pipeStream } from '../common/http';
import { maxImageBytes } from '../config/env.validation';

const IMMUTABLE = 'private, max-age=31536000, immutable';

@ApiTags('images')
@ApiCookieAuth('dashboard')
@Controller('images')
@UseGuards(DashboardAuthGuard)
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  @Get()
  @ApiOperation({ summary: 'List images (newest first, paginated, filterable)' })
  list(@Query() query: ListQueryDto) {
    return this.images.list(query);
  }

  @Post('upload')
  @ApiOperation({ summary: 'Upload an image (multipart, streamed to SeaweedFS)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        name: { type: 'string' },
        data: { type: 'string' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file'))
  upload(
    @UploadedFile(
      new ParseFilePipe({
        validators: [new MaxFileSizeValidator({ maxSize: maxImageBytes() })],
      }),
    )
    file: StreamedFile,
    @Body('name') name?: string,
    @Body('data') data?: string,
  ) {
    return this.images.createFromUpload(file, name, data);
  }

  @Post('base64')
  @ApiOperation({ summary: 'Create an image from a base64 / data URL string' })
  createFromBase64(@Body() dto: CreateBase64Dto) {
    return this.images.createFromBase64(dto);
  }

  @Post('delete-many')
  @ApiOperation({ summary: 'Delete several images (runs in parallel)' })
  deleteMany(@Body() dto: DeleteManyDto) {
    return this.images.removeMany(dto.ids);
  }

  @Get(':id/file')
  async file(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    // Image content never changes for a given id, so the id is a strong validator.
    const etag = `"img-${id}"`;
    if (etagMatches(req.headers['if-none-match'], etag)) {
      await this.images.findReady(id); // still 404 if deleted
      res.setHeader('ETag', etag);
      res.status(304).end();
      return;
    }
    const object = await this.images.getFileStream(id);
    res.setHeader('Content-Type', object.contentType);
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', IMMUTABLE);
    if (object.contentLength) res.setHeader('Content-Length', object.contentLength);
    res.setHeader('Content-Disposition', contentDisposition('inline', object.name));
    pipeStream(object.body, res);
  }

  @Get(':id/thumb')
  @ApiOperation({ summary: 'Thumbnail (WebP, 320px)' })
  async thumb(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    const etag = `"ithumb-${id}"`;
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.setHeader('ETag', etag);
      res.status(304).end();
      return;
    }
    const object = await this.images.getThumbStream(id);
    res.setHeader('Content-Type', object.contentType || 'image/webp');
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', IMMUTABLE);
    if (object.contentLength) res.setHeader('Content-Length', object.contentLength);
    pipeStream(object.body, res);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.images.remove(id);
  }
}
