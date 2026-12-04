import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';
import { TtlCache } from '../common/ttl-cache';
import { ApiTokenDocument, ApiTokenRecord } from './schemas/tenancy.schemas';
import { Principal, assertInScope, scopeFor } from './principal';
import { PrefixesService } from './prefixes.service';

interface VerifiedToken {
  tokenId: string;
  prefix: string;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/**
 * Per-folder upload tokens for the ML team. 64 hex chars, like the original ML_API_TOKEN.
 * Stored as sha256 (lookup) + AES-256-GCM ciphertext (so admins can view/copy it).
 * Verification is cached per replica for 30s, so part uploads do not hit MongoDB;
 * a revoked token stops working within that window.
 */
@Injectable()
export class TokensService {
  private readonly cache = new TtlCache<VerifiedToken | null>(30_000);
  private readonly lastTouched = new Map<string, number>();

  constructor(
    @InjectModel(ApiTokenRecord.name) private readonly tokenModel: Model<ApiTokenDocument>,
    private readonly prefixes: PrefixesService,
  ) {}

  private key() {
    const secret = (process.env.TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET || '').trim();
    return createHash('sha256').update(`api-token:${secret}`).digest();
  }

  private encrypt(token: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const enc = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
  }

  private decrypt(value: string) {
    const [iv, tag, enc] = value.split('.').map((s) => Buffer.from(s, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', this.key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  }

  async verify(raw: string): Promise<VerifiedToken> {
    const token = (raw || '').trim();
    if (!token || token.length > 200) throw new UnauthorizedException('Missing or invalid ML API token');
    const hash = sha256(token);
    let hit = this.cache.get(hash);
    if (hit === undefined) {
      const doc = await this.tokenModel.findOne({ tokenHash: hash, revoked: false }).lean();
      hit = doc ? { tokenId: String(doc._id), prefix: doc.prefix } : null;
      this.cache.set(hash, hit, hit ? 30_000 : 10_000);
    }
    if (!hit) throw new UnauthorizedException('Missing or invalid ML API token');
    this.touch(hit.tokenId);
    return hit;
  }

  /** Record lastUsedAt at most every 5 minutes per token per replica. */
  private touch(tokenId: string) {
    const now = Date.now();
    if (now - (this.lastTouched.get(tokenId) || 0) < 5 * 60e3) return;
    this.lastTouched.set(tokenId, now);
    void this.tokenModel.updateOne({ _id: tokenId }, { $set: { lastUsedAt: new Date() } }).exec();
  }

  /** Import a token string as-is (used for the legacy ML_API_TOKEN from .env). Idempotent. */
  async importToken(token: string, prefix: string, name: string) {
    const tokenHash = sha256(token.trim());
    await this.tokenModel
      .updateOne(
        { tokenHash },
        {
          $setOnInsert: {
            name,
            prefix,
            tokenHash,
            tokenEnc: this.encrypt(token.trim()),
            last4: token.trim().slice(-4),
            createdBy: 'bootstrap (.env ML_API_TOKEN)',
            revoked: false,
          },
        },
        { upsert: true },
      )
      .catch((err) => {
        if (err?.code !== 11000) throw err;
      });
  }

  async list(p: Principal, prefix?: string) {
    const scope = scopeFor(p, prefix);
    const filter: Record<string, any> = scope ? { prefix: scope } : {};
    const rows = await this.tokenModel.find(filter).sort({ revoked: 1, createdAt: -1 }).lean();
    return rows.map((t) => this.toPublic(t));
  }

  async create(p: Principal, dto: { prefix: string; name?: string }) {
    const prefix = await this.prefixes.requireExisting(dto.prefix);
    const token = randomBytes(32).toString('hex');
    const doc = await this.tokenModel.create({
      name: (dto.name || '').trim() || `${prefix} ML token`,
      prefix,
      tokenHash: sha256(token),
      tokenEnc: this.encrypt(token),
      last4: token.slice(-4),
      createdBy: p.username,
    });
    return { ...this.toPublic(doc.toObject()), token };
  }

  async reveal(p: Principal, id: string) {
    const doc = await this.find(id);
    assertInScope(p, doc.prefix);
    if (!doc.tokenEnc) throw new BadRequestException('This token cannot be displayed');
    try {
      return { id, prefix: doc.prefix, token: this.decrypt(doc.tokenEnc) };
    } catch {
      throw new BadRequestException(
        'Token cannot be decrypted (JWT_SECRET / TOKEN_ENCRYPTION_KEY changed). It still works; create a new one to view it.',
      );
    }
  }

  async revoke(id: string) {
    const doc = await this.find(id);
    await this.tokenModel.updateOne(
      { _id: doc._id },
      { $set: { revoked: true, revokedAt: new Date() } },
    );
    this.cache.clear();
    return { ok: true };
  }

  private async find(id: string) {
    if (!isValidObjectId(id)) throw new NotFoundException('Token not found');
    const doc = await this.tokenModel.findById(id).lean();
    if (!doc) throw new NotFoundException('Token not found');
    return doc;
  }

  private toPublic(t: any) {
    return {
      id: String(t._id),
      name: t.name,
      prefix: t.prefix,
      preview: `••••${t.last4}`,
      createdBy: t.createdBy,
      createdAt: t.createdAt,
      lastUsedAt: t.lastUsedAt || null,
      revoked: !!t.revoked,
      revokedAt: t.revokedAt || null,
    };
  }
}
