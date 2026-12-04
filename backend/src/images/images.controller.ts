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
import { CurrentUser, Principal, Roles, scopeFor } from '../tenancy/principal';

const IMMUTABLE = 'private, max-age=31536000, immutable';

@ApiTags('images')
@ApiCookieAuth('dashboard')
@Controller('images')
@UseGuards(DashboardAuthGuard)
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  @Get()
  @ApiOperation({
    summary: 'List images in your folder (super admin: all, or ?prefix=). Paginated, filterable.',
  })
  list(@CurrentUser() user: Principal, @Query() query: ListQueryDto) {
    return this.images.list(query, scopeFor(user, query.prefix));
  }

  @Post('upload')
  @Roles('superadmin', 'admin')
  @ApiOperation({
    summary:
      'Upload an image (multipart, streamed to SeaweedFS). Super admin passes ?prefix=<folder>; admins upload to their own.',
  })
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
  @Roles('superadmin', 'admin')
  @ApiOperation({ summary: 'Create an image from a base64 / data URL string' })
  createFromBase64(@CurrentUser() user: Principal, @Body() dto: CreateBase64Dto) {
    return this.images.createFromBase64(dto, user);
  }

  @Post('delete-many')
  @Roles('superadmin', 'admin')
  @ApiOperation({ summary: 'Delete several images in your folder (admins)' })
  deleteMany(@CurrentUser() user: Principal, @Body() dto: DeleteManyDto) {
    return this.images.removeMany(dto.ids, user);
  }

  @Get(':id/file')
  async file(
    @CurrentUser() user: Principal,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    // Image content never changes for a given id, so the id is a strong validator.
    const etag = `"img-${id}"`;
    if (etagMatches(req.headers['if-none-match'], etag)) {
      await this.images.findReady(id, user); // still 404 if deleted or out of scope
      res.setHeader('ETag', etag);
      res.status(304).end();
      return;
    }
    const object = await this.images.getFileStream(id, user);
    res.setHeader('Content-Type', object.contentType);
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', IMMUTABLE);
    if (object.contentLength) res.setHeader('Content-Length', object.contentLength);
    res.setHeader(
      'Content-Disposition',
      contentDisposition(req.query.download ? 'attachment' : 'inline', object.name),
    );
    pipeStream(object.body, res);
  }

  @Get(':id/thumb')
  @ApiOperation({ summary: 'Thumbnail (WebP, 320px)' })
  async thumb(
    @CurrentUser() user: Principal,
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const etag = `"ithumb-${id}"`;
    if (etagMatches(req.headers['if-none-match'], etag)) {
      await this.images.findReady(id, user);
      res.setHeader('ETag', etag);
      res.status(304).end();
      return;
    }
    const object = await this.images.getThumbStream(id, user);
    res.setHeader('Content-Type', object.contentType || 'image/webp');
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', IMMUTABLE);
    if (object.contentLength) res.setHeader('Content-Length', object.contentLength);
    pipeStream(object.body, res);
  }

  @Delete(':id')
  @Roles('superadmin', 'admin')
  remove(@CurrentUser() user: Principal, @Param('id') id: string) {
    return this.images.remove(id, user);
  }
}
