import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { TtlCache } from '../common/ttl-cache';
import { Role, UserDocument, UserRecord } from './schemas/tenancy.schemas';
import { Principal, isSuper } from './principal';
import { PrefixesService } from './prefixes.service';

const BCRYPT_ROUNDS = 10;
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._@-]{2,63}$/;
// Compared against when the username does not exist, so timing does not reveal valid names.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer', BCRYPT_ROUNDS);

export interface CachedUser {
  id: string;
  username: string;
  role: Role;
  prefix: string;
  disabled: boolean;
  tokenVersion: number;
}

function toCached(u: any): CachedUser {
  return {
    id: String(u._id),
    username: u.username,
    role: u.role,
    prefix: u.prefix || '',
    disabled: !!u.disabled,
    tokenVersion: u.tokenVersion || 0,
  };
}

export function validatePassword(password: string) {
  if (!password || password.length < 8) {
    throw new BadRequestException('Password must be at least 8 characters');
  }
  if (password.length > 200) throw new BadRequestException('Password is too long');
}

@Injectable()
export class UsersService {
  /** Session lookups hit this, not MongoDB. Changes reach other replicas within 30s. */
  private readonly cache = new TtlCache<CachedUser | null>(30_000);

  constructor(
    @InjectModel(UserRecord.name) private readonly userModel: Model<UserDocument>,
    private readonly prefixes: PrefixesService,
  ) {}

  /** Cached user lookup; `fresh` skips the cache (e.g. a token newer than the cached record). */
  async findForSession(id: string, fresh = false): Promise<CachedUser | null> {
    const hit = fresh ? undefined : this.cache.get(id);
    if (hit !== undefined) return hit;
    const doc = isValidObjectId(id) ? await this.userModel.findById(id).lean() : null;
    const value = doc ? toCached(doc) : null;
    this.cache.set(id, value);
    return value;
  }

  async verifyLogin(username: string, password: string) {
    const name = (username || '').trim().toLowerCase();
    const doc = await this.userModel.findOne({ username: name }).lean();
    const ok = await bcrypt.compare(password || '', doc?.passwordHash || DUMMY_HASH);
    if (!doc || !ok || doc.disabled) {
      throw new UnauthorizedException('Invalid username or password');
    }
    void this.userModel.updateOne({ _id: doc._id }, { $set: { lastLoginAt: new Date() } }).exec();
    return toCached(doc);
  }

  async hasSuperadmin() {
    return !!(await this.userModel.exists({ role: 'superadmin' }));
  }

  async createSuperadmin(username: string, password: string) {
    await this.userModel.create({
      username: username.trim().toLowerCase(),
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
      role: 'superadmin',
      prefix: '',
      createdBy: 'bootstrap',
    });
  }

  async list(p: Principal, prefix?: string) {
    const filter: Record<string, any> = {};
    if (isSuper(p)) {
      if (prefix) filter.prefix = prefix;
    } else {
      filter.prefix = p.prefix;
      filter.role = { $in: ['admin', 'user'] };
    }
    const rows = await this.userModel.find(filter).sort({ role: 1, username: 1 }).lean();
    return rows.map((u) => this.toPublic(u));
  }

  async create(
    p: Principal,
    dto: { username: string; password: string; role: Role; prefix?: string },
  ) {
    const username = (dto.username || '').trim().toLowerCase();
    if (!USERNAME_PATTERN.test(username)) {
      throw new BadRequestException(
        'Username: 3-64 chars, lower-case letters, digits, ".", "_", "-" or "@"',
      );
    }
    validatePassword(dto.password);
    let role: Role;
    let prefix: string;
    if (isSuper(p)) {
      if (dto.role !== 'admin' && dto.role !== 'user') {
        throw new BadRequestException('Role must be admin or user');
      }
      role = dto.role;
      prefix = await this.prefixes.requireExisting(dto.prefix);
    } else if (p.role === 'admin') {
      if (dto.role && dto.role !== 'user') {
        throw new ForbiddenException('Admins can only create users');
      }
      if (dto.prefix && dto.prefix !== p.prefix) {
        throw new ForbiddenException('Admins can only create users in their own folder');
      }
      role = 'user';
      prefix = p.prefix;
    } else {
      throw new ForbiddenException('Not allowed');
    }
    try {
      const doc = await this.userModel.create({
        username,
        passwordHash: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
        role,
        prefix,
        createdBy: p.username,
      });
      return this.toPublic(doc.toObject());
    } catch (err: any) {
      if (err?.code === 11000) throw new ConflictException(`Username "${username}" is taken`);
      throw err;
    }
  }

  async update(
    p: Principal,
    id: string,
    dto: { password?: string; disabled?: boolean; role?: Role; prefix?: string },
  ) {
    const target = await this.manageable(p, id);
    const set: Record<string, any> = {};
    let endSessions = false;
    if (dto.password !== undefined) {
      validatePassword(dto.password);
      set.passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);
      endSessions = true;
    }
    if (dto.disabled !== undefined) {
      set.disabled = !!dto.disabled;
      endSessions = endSessions || !!dto.disabled;
    }
    if (dto.role !== undefined || dto.prefix !== undefined) {
      if (!isSuper(p)) throw new ForbiddenException('Only the super admin can change role or folder');
      if (dto.role !== undefined) {
        if (dto.role !== 'admin' && dto.role !== 'user') {
          throw new BadRequestException('Role must be admin or user');
        }
        set.role = dto.role;
      }
      if (dto.prefix !== undefined) set.prefix = await this.prefixes.requireExisting(dto.prefix);
      endSessions = true;
    }
    const update: Record<string, any> = { $set: set };
    if (endSessions) update.$inc = { tokenVersion: 1 };
    const doc = await this.userModel.findByIdAndUpdate(target._id, update, { new: true }).lean();
    this.cache.delete(String(target._id));
    return this.toPublic(doc);
  }

  async remove(p: Principal, id: string) {
    const target = await this.manageable(p, id);
    await this.userModel.deleteOne({ _id: target._id });
    this.cache.delete(String(target._id));
    return { ok: true };
  }

  async changeOwnPassword(p: Principal, current: string, next: string) {
    const doc = await this.userModel.findById(p.id).lean();
    if (!doc || !(await bcrypt.compare(current || '', doc.passwordHash))) {
      throw new BadRequestException('Current password is wrong');
    }
    validatePassword(next);
    const updated = await this.userModel
      .findByIdAndUpdate(
        doc._id,
        { $set: { passwordHash: await bcrypt.hash(next, BCRYPT_ROUNDS) }, $inc: { tokenVersion: 1 } },
        { new: true },
      )
      .lean();
    this.cache.delete(p.id);
    return toCached(updated);
  }

  /** Superadmin manages admins/users; admin manages users of their own folder. */
  private async manageable(p: Principal, id: string) {
    if (!isValidObjectId(id)) throw new NotFoundException('User not found');
    if (id === p.id) {
      throw new ForbiddenException('Use "change password" for your own account');
    }
    const target = await this.userModel.findById(id).lean();
    if (!target) throw new NotFoundException('User not found');
    if (target.role === 'superadmin') throw new ForbiddenException('The super admin cannot be changed here');
    if (isSuper(p)) return target;
    if (p.role === 'admin' && target.role === 'user' && target.prefix === p.prefix) return target;
    throw new NotFoundException('User not found');
  }

  toPublic(u: any) {
    return {
      id: String(u._id),
      username: u.username,
      role: u.role,
      prefix: u.prefix || null,
      disabled: !!u.disabled,
      createdBy: u.createdBy,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt || null,
    };
  }
}
