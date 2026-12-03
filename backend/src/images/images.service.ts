import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { S3StorageService } from '../s3/s3.service';
import { ImageRecord, ImageDocument } from './schemas/image.schema';
import { CreateBase64Dto } from './dto/create-base64.dto';

@Injectable()
export class ImagesService {
  constructor(
    @InjectModel(ImageRecord.name)
    private readonly imageModel: Model<ImageDocument>,
    private readonly s3: S3StorageService,
  ) {}

  async list() {
    const items = await this.imageModel.find().sort({ createdAt: -1 }).lean();
    return items.map((item) => this.toPublic(item));
  }

  async createFromUpload(file: Express.Multer.File, name?: string, data?: string) {
    const originalName = file.originalname || 'upload.bin';
    const key = this.s3.buildKey(originalName);
    const stored = await this.s3.putObject({
      key,
      body: file.buffer,
      contentType: file.mimetype || 'application/octet-stream',
    });

    const doc = await this.imageModel.create({
      name: name?.trim() || originalName,
      data: data || '',
      originalName,
      s3Key: stored.key,
      s3Bucket: stored.bucket,
      contentType: file.mimetype,
      size: file.size,
      source: 'upload',
    });

    return this.toPublic(doc.toObject());
  }

  async createFromBase64(dto: CreateBase64Dto) {
    const parsed = this.parseBase64(dto.imageBase64);
    const ext = this.extFromMime(parsed.contentType);
    const originalName = `${dto.name.replace(/[^\w.\-]+/g, '_')}.${ext}`;
    const key = this.s3.buildKey(originalName);
    const stored = await this.s3.putObject({
      key,
      body: parsed.buffer,
      contentType: parsed.contentType,
    });

    const doc = await this.imageModel.create({
      name: dto.name,
      data: dto.data || '',
      originalName,
      s3Key: stored.key,
      s3Bucket: stored.bucket,
      contentType: parsed.contentType,
      size: parsed.buffer.length,
      source: 'base64',
    });

    return this.toPublic(doc.toObject());
  }

  async getFile(id: string) {
    const doc = await this.imageModel.findById(id);
    if (!doc) {
      throw new NotFoundException('Image not found');
    }
    const object = await this.s3.getObject(doc.s3Key);
    return {
      ...object,
      contentType: object.contentType || doc.contentType,
      name: doc.originalName || doc.name,
    };
  }

  async remove(id: string) {
    const doc = await this.imageModel.findById(id);
    if (!doc) {
      throw new NotFoundException('Image not found');
    }
    await this.s3.deleteObject(doc.s3Key);
    await doc.deleteOne();
    return { ok: true };
  }

  private toPublic(item: any) {
    const id = String(item._id);
    return {
      id,
      name: item.name,
      data: item.data,
      originalName: item.originalName,
      contentType: item.contentType,
      size: item.size,
      source: item.source,
      s3Key: item.s3Key,
      createdAt: item.createdAt,
      url: `/api/images/${id}/file`,
    };
  }

  private parseBase64(input: string) {
    const trimmed = input.trim();
    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
    const contentType = match?.[1] || 'image/jpeg';
    const payload = match?.[2] || trimmed;
    const buffer = Buffer.from(payload, 'base64');
    if (!buffer.length) {
      throw new BadRequestException('Invalid base64 image');
    }
    return { contentType, buffer };
  }

  private extFromMime(mime: string) {
    const map: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/svg+xml': 'svg',
    };
    return map[mime] || 'bin';
  }
}
