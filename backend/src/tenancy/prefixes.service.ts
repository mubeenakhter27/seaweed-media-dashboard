import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TtlCache } from '../common/ttl-cache';
import { trimSlashes } from '../common/paths';
import { ImageRecord, ImageDocument } from '../images/schemas/image.schema';
import { VideoRecord, VideoDocument } from '../videos/schemas/video.schema';
import {
  ApiTokenDocument,
  ApiTokenRecord,
  PrefixDocument,
  PrefixRecord,
  UserDocument,
  UserRecord,
} from './schemas/tenancy.schemas';
import { Principal, isSuper } from './principal';

export const PREFIX_PATTERN = /^[a-z0-9][a-z0-9_-]{1,62}$/;

export interface PrefixStats {
  videos: number;
  readyVideos: number;
  uploadingVideos: number;
  videoBytes: number;
  images: number;
  imageBytes: number;
  users: number;
  tokens: number;
  lastUploadAt: Date | null;
}

const EMPTY_STATS: PrefixStats = {
  videos: 0,
  readyVideos: 0,
  uploadingVideos: 0,
  videoBytes: 0,
  images: 0,
  imageBytes: 0,
  users: 0,
  tokens: 0,
  lastUploadAt: null,
};

@Injectable()
export class PrefixesService {
  /** Known prefix names, refreshed at most every 30s (validation on every upload). */
  private names = new TtlCache<Set<string>>(30_000, 1);
  /** Dashboard stats, refreshed at most every 15s so the overview stays cheap. */
  private stats = new TtlCache<Map<string, PrefixStats>>(15_000, 1);

  constructor(
    @InjectModel(PrefixRecord.name) private readonly prefixModel: Model<PrefixDocument>,
    @InjectModel(UserRecord.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(ApiTokenRecord.name) private readonly tokenModel: Model<ApiTokenDocument>,
    @InjectModel(VideoRecord.name) private readonly videoModel: Model<VideoDocument>,
    @InjectModel(ImageRecord.name) private readonly imageModel: Model<ImageDocument>,
  ) {}

  reservedNames() {
    const backupRoot = trimSlashes(process.env.BACKUP_PREFIX || 'backups/mongo').split('/')[0];
    return new Set([backupRoot, 'backups', 'api', 'admin']);
  }

  async allNames(): Promise<Set<string>> {
    const cached = this.names.get('all');
    if (cached) return cached;
    const rows = await this.prefixModel.find().select('name').lean();
    const set = new Set(rows.map((r) => r.name));
    this.names.set('all', set);
    return set;
  }

  async exists(name: string) {
    if (!name) return false;
    if ((await this.allNames()).has(name)) return true;
    // Created on another replica within the cache window?
    const found = await this.prefixModel.exists({ name });
    if (found) this.names.clear();
    return !!found;
  }

  async requireExisting(name: string | undefined | null) {
    const value = (name || '').trim();
    if (!value) throw new BadRequestException('A folder (prefix) is required');
    if (!(await this.exists(value))) throw new BadRequestException(`Folder "${value}" does not exist`);
    return value;
  }

  /** Folder a dashboard upload goes to. Super admin must name one; admins use their own. */
  async resolveUploadPrefix(p: Principal, requested?: string | null) {
    if (p.role === 'user') throw new ForbiddenException('Viewers cannot upload');
    const want = (requested || '').trim();
    if (isSuper(p)) return this.requireExisting(want);
    if (want && want !== p.prefix) throw new ForbiddenException('No access to this folder');
    return this.requireExisting(p.prefix);
  }

  /** Create if missing (used by migration and legacy token import). */
  async ensure(name: string, createdBy = 'system') {
    await this.prefixModel.updateOne(
      { name },
      { $setOnInsert: { name, displayName: name, description: '', createdBy } },
      { upsert: true },
    ).catch((err) => {
      if (err?.code !== 11000) throw err;
    });
    this.names.clear();
  }

  async list(p: Principal) {
    const filter = isSuper(p) ? {} : { name: p.prefix || '__none__' };
    const [rows, stats] = await Promise.all([
      this.prefixModel.find(filter).sort({ name: 1 }).lean(),
      this.loadStats(),
    ]);
    return rows.map((r) => ({
      name: r.name,
      displayName: r.displayName || r.name,
      description: r.description,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      stats: stats.get(r.name) || { ...EMPTY_STATS },
    }));
  }

  async create(p: Principal, dto: { name: string; displayName?: string; description?: string }) {
    const name = (dto.name || '').trim().toLowerCase();
    if (!PREFIX_PATTERN.test(name)) {
      throw new BadRequestException(
        'Folder name: 2-63 chars, lower-case letters, digits, "-" or "_", starting with a letter or digit',
      );
    }
    if (this.reservedNames().has(name)) {
      throw new BadRequestException(`"${name}" is reserved`);
    }
    try {
      const doc = await this.prefixModel.create({
        name,
        displayName: (dto.displayName || '').trim() || name,
        description: (dto.description || '').trim(),
        createdBy: p.username,
      });
      this.names.clear();
      this.stats.clear();
      return { name: doc.name, displayName: doc.displayName, description: doc.description };
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException(`Folder "${name}" already exists`);
      throw err;
    }
  }

  async update(name: string, dto: { displayName?: string; description?: string }) {
    const set: Record<string, string> = {};
    if (dto.displayName !== undefined) set.displayName = dto.displayName.trim() || name;
    if (dto.description !== undefined) set.description = dto.description.trim();
    const doc = await this.prefixModel.findOneAndUpdate({ name }, { $set: set }, { new: true }).lean();
    if (!doc) throw new NotFoundException(`Folder "${name}" not found`);
    return { name: doc.name, displayName: doc.displayName, description: doc.description };
  }

  /** Only empty folders can be removed, so a click can never wipe a client's data. */
  async remove(name: string) {
    const [videos, images, users, tokens] = await Promise.all([
      this.videoModel.countDocuments({ prefix: name }),
      this.imageModel.countDocuments({ prefix: name }),
      this.userModel.countDocuments({ prefix: name }),
      this.tokenModel.countDocuments({ prefix: name, revoked: false }),
    ]);
    if (videos || images || users || tokens) {
      throw new ConflictException(
        `Folder is not empty (${videos} videos, ${images} images, ${users} users, ${tokens} active tokens). Remove them first.`,
      );
    }
    const res = await this.prefixModel.deleteOne({ name });
    if (!res.deletedCount) throw new NotFoundException(`Folder "${name}" not found`);
    await this.tokenModel.deleteMany({ prefix: name, revoked: true });
    this.names.clear();
    this.stats.clear();
    return { ok: true };
  }

  private async loadStats() {
    const cached = this.stats.get('all');
    if (cached) return cached;
    const live = { status: { $ne: 'deleting' } };
    const [videos, images, users, tokens] = await Promise.all([
      this.videoModel.aggregate([
        { $match: live },
        {
          $group: {
            _id: '$prefix',
            videos: { $sum: 1 },
            readyVideos: { $sum: { $cond: [{ $eq: ['$status', 'ready'] }, 1, 0] } },
            uploadingVideos: { $sum: { $cond: [{ $eq: ['$status', 'uploading'] }, 1, 0] } },
            videoBytes: { $sum: '$size' },
            last: { $max: '$createdAt' },
          },
        },
      ]),
      this.imageModel.aggregate([
        { $match: live },
        {
          $group: {
            _id: '$prefix',
            images: { $sum: 1 },
            imageBytes: { $sum: '$size' },
            last: { $max: '$createdAt' },
          },
        },
      ]),
      this.userModel.aggregate([{ $group: { _id: '$prefix', n: { $sum: 1 } } }]),
      this.tokenModel.aggregate([
        { $match: { revoked: false } },
        { $group: { _id: '$prefix', n: { $sum: 1 } } },
      ]),
    ]);
    const map = new Map<string, PrefixStats>();
    const get = (k: string) => {
      if (!map.has(k)) map.set(k, { ...EMPTY_STATS });
      return map.get(k)!;
    };
    const later = (a: Date | null, b?: Date) => (b && (!a || b > a) ? b : a);
    for (const r of videos) {
      const s = get(String(r._id));
      Object.assign(s, {
        videos: r.videos,
        readyVideos: r.readyVideos,
        uploadingVideos: r.uploadingVideos,
        videoBytes: r.videoBytes,
      });
      s.lastUploadAt = later(s.lastUploadAt, r.last);
    }
    for (const r of images) {
      const s = get(String(r._id));
      s.images = r.images;
      s.imageBytes = r.imageBytes;
      s.lastUploadAt = later(s.lastUploadAt, r.last);
    }
    for (const r of users) get(String(r._id)).users = r.n;
    for (const r of tokens) get(String(r._id)).tokens = r.n;
    this.stats.set('all', map);
    return map;
  }
}
