import {
  Body,
  Controller,
  Delete,
  Get,
  MaxFileSizeValidator,
  Param,
  ParseFilePipe,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { Response } from 'express';
import { ImagesService } from './images.service';
import { CreateBase64Dto } from './dto/create-base64.dto';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';

const maxBytes = () =>
  Number(process.env.MAX_FILE_SIZE_MB || 20) * 1024 * 1024;

@Controller('images')
@UseGuards(DashboardAuthGuard)
export class ImagesController {
  constructor(private readonly images: ImagesService) {}

  @Get()
  list() {
    return this.images.list();
  }

  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
    }),
  )
  upload(
    @UploadedFile(
      new ParseFilePipe({
        validators: [new MaxFileSizeValidator({ maxSize: maxBytes() })],
      }),
    )
    file: Express.Multer.File,
    @Body('name') name?: string,
    @Body('data') data?: string,
  ) {
    return this.images.createFromUpload(file, name, data);
  }

  @Post('base64')
  createFromBase64(@Body() dto: CreateBase64Dto) {
    return this.images.createFromBase64(dto);
  }

  @Get(':id/file')
  async file(@Param('id') id: string, @Res() res: Response) {
    const object = await this.images.getFile(id);
    res.setHeader('Content-Type', object.contentType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${object.name.replace(/"/g, '')}"`,
    );
    res.send(object.body);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.images.remove(id);
  }
}
