import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ImageRecord, ImageDocument } from '../images/schemas/image.schema';
import { VideoRecord, VideoDocument } from '../videos/schemas/video.schema';
import { PrefixesService } from './prefixes.service';
import { TokensService } from './tokens.service';
import { UsersService } from './users.service';

/**
 * Runs before the app starts listening (and is safe on every replica, every boot):
 *  1. Create the super admin from ADMIN_USERNAME / ADMIN_PASSWORD if none exists.
 *  2. Import the legacy ML_API_TOKEN from .env as a token for LEGACY_ML_PREFIX (default ml-videos),
 *     so the ML team's current token keeps working unchanged.
 *  3. Give every existing video/image a `prefix` = first folder of its S3 key, and create
 *     those prefixes. Nothing moves in SeaweedFS.
 */
@Injectable()
export class TenancyBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(TenancyBootstrapService.name);

  constructor(
    private readonly users: UsersService,
    private readonly tokens: TokensService,
    private readonly prefixes: PrefixesService,
    @InjectModel(VideoRecord.name) private readonly videoModel: Model<VideoDocument>,
    @InjectModel(ImageRecord.name) private readonly imageModel: Model<ImageDocument>,
  ) {}

  async onModuleInit() {
    await this.seedSuperadmin();
    await this.importLegacyToken();
    await this.migrateRecords();
  }

  private async seedSuperadmin() {
    if (await this.users.hasSuperadmin()) return;
    const username = (process.env.ADMIN_USERNAME || 'admin').trim();
    const password = process.env.ADMIN_PASSWORD || '';
    if (password.length < 8) {
      throw new Error(
        'No super admin exists yet: set ADMIN_PASSWORD (8+ characters) in .env so one can be created.',
      );
    }
    try {
      await this.users.createSuperadmin(username, password);
      this.logger.log(`Created super admin "${username.toLowerCase()}" from ADMIN_USERNAME/ADMIN_PASSWORD`);
    } catch (err: any) {
      if (err?.code !== 11000) throw err; // another replica created it first
    }
  }

  private async importLegacyToken() {
    const token = (process.env.ML_API_TOKEN || '').trim();
    if (!token) return;
    const prefix = (process.env.LEGACY_ML_PREFIX || process.env.VIDEO_PREFIX || 'ml-videos').trim();
    await this.prefixes.ensure(prefix);
    await this.tokens.importToken(token, prefix, 'Legacy ML token (from .env)');
  }

  /** Idempotent: only touches records that have no prefix yet. Returns counts. */
  async migrateRecords() {
    const setFromKey = [
      { $set: { prefix: { $arrayElemAt: [{ $split: ['$s3Key', '/'] }, 0] } } },
    ];
    const missing = { $or: [{ prefix: { $exists: false } }, { prefix: '' }, { prefix: null }] };
    const [v, i] = await Promise.all([
      this.videoModel.updateMany(missing, setFromKey),
      this.imageModel.updateMany(missing, setFromKey),
    ]);
    if (v.modifiedCount || i.modifiedCount) {
      this.logger.log(
        `Assigned folders to ${v.modifiedCount} existing video(s) and ${i.modifiedCount} image(s)`,
      );
    }
    const names = new Set<string>([
      ...(await this.videoModel.distinct('prefix')),
      ...(await this.imageModel.distinct('prefix')),
    ].filter(Boolean).map(String));
    const known = await this.prefixes.allNames();
    let created = 0;
    for (const name of names) {
      if (!known.has(name)) {
        await this.prefixes.ensure(name);
        created += 1;
      }
    }
    if (created) this.logger.log(`Created ${created} folder(s) found in existing data`);
    return { videos: v.modifiedCount, images: i.modifiedCount, prefixesCreated: created };
  }
}
