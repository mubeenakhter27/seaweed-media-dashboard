import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Types } from 'mongoose';

export class ListQueryDto {
  /** Page size (1-200, default 50). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** Opaque cursor from the previous page's nextCursor. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  /** Case-insensitive text search over name, original file name and ML job id. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  /** Only items created at or after this ISO date/time. */
  @IsOptional()
  @IsDateString()
  from?: string;

  /** Only items created at or before this ISO date/time. */
  @IsOptional()
  @IsDateString()
  to?: string;

  /** Folder to list. Super admin: any (omit for all). Others: only their own. */
  @IsOptional()
  @IsString()
  @MaxLength(63)
  prefix?: string;
}

export class VideoListQueryDto extends ListQueryDto {
  /** uploading | completing | ready | expired */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  status?: string;

  /** ML job path prefix, e.g. "store-12" or "store-12/cam-3". */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  mlJobId?: string;
}

export function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function encodeCursor(doc: { createdAt?: Date; _id: unknown }) {
  const created = doc.createdAt ? new Date(doc.createdAt).toISOString() : '';
  return Buffer.from(`${created}|${String(doc._id)}`).toString('base64url');
}

/** Filter for "items after this cursor" in createdAt desc, _id desc order. */
export function cursorFilter(cursor?: string) {
  if (!cursor) {
    return null;
  }
  const [created, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const date = new Date(created);
  if (!id || !Types.ObjectId.isValid(id) || Number.isNaN(date.getTime())) {
    throw new BadRequestException('Invalid cursor');
  }
  const oid = new Types.ObjectId(id);
  return {
    $or: [{ createdAt: { $lt: date } }, { createdAt: date, _id: { $lt: oid } }],
  };
}

export function dateFilter(from?: string, to?: string) {
  if (!from && !to) {
    return null;
  }
  const range: Record<string, Date> = {};
  if (from) range.$gte = new Date(from);
  if (to) {
    const end = new Date(to);
    // A bare date (YYYY-MM-DD) means "through the end of that day".
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) end.setUTCHours(23, 59, 59, 999);
    range.$lte = end;
  }
  return { createdAt: range };
}

export function textFilter(q: string | undefined, fields: string[]) {
  const text = (q || '').trim();
  if (!text) {
    return null;
  }
  const re = new RegExp(escapeRegex(text), 'i');
  return { $or: fields.map((f) => ({ [f]: re })) };
}

export function andFilters(...parts: (Record<string, any> | null)[]) {
  const list = parts.filter(Boolean) as Record<string, any>[];
  if (list.length === 0) return {};
  if (list.length === 1) return list[0];
  return { $and: list };
}

export const DEFAULT_PAGE_SIZE = 50;
