import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type Role = 'superadmin' | 'admin' | 'user';
export const ROLES: Role[] = ['superadmin', 'admin', 'user'];

/** A client folder inside the single bucket, e.g. "client-a" -> s3://bucket/client-a/... */
@Schema({ timestamps: true, collection: 'prefixes' })
export class PrefixRecord {
  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ default: '' })
  displayName: string;

  @Prop({ default: '' })
  description: string;

  @Prop({ default: '' })
  createdBy: string;

  createdAt?: Date;
  updatedAt?: Date;
}
export type PrefixDocument = HydratedDocument<PrefixRecord>;
export const PrefixSchema = SchemaFactory.createForClass(PrefixRecord);

@Schema({ timestamps: true, collection: 'users' })
export class UserRecord {
  /** Lower-case login name. */
  @Prop({ required: true, unique: true })
  username: string;

  @Prop({ required: true })
  passwordHash: string;

  @Prop({ required: true })
  role: Role;

  /** Folder this admin/user belongs to. Empty for superadmin (sees everything). */
  @Prop({ default: '' })
  prefix: string;

  @Prop({ default: false })
  disabled: boolean;

  /** Bumped on password change/disable/role change to end existing sessions. */
  @Prop({ default: 0 })
  tokenVersion: number;

  @Prop({ default: '' })
  createdBy: string;

  @Prop()
  lastLoginAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}
export type UserDocument = HydratedDocument<UserRecord>;
export const UserSchema = SchemaFactory.createForClass(UserRecord);
UserSchema.index({ prefix: 1, role: 1 });

/** Upload token for the ML team, scoped to one prefix. */
@Schema({ timestamps: true, collection: 'api_tokens' })
export class ApiTokenRecord {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  prefix: string;

  /** sha256(token) hex, for fast lookup. */
  @Prop({ required: true, unique: true })
  tokenHash: string;

  /** AES-256-GCM encrypted token, so admins can view/copy it later. */
  @Prop({ default: '' })
  tokenEnc: string;

  @Prop({ default: '' })
  last4: string;

  @Prop({ default: '' })
  createdBy: string;

  @Prop()
  lastUsedAt?: Date;

  @Prop({ default: false })
  revoked: boolean;

  @Prop()
  revokedAt?: Date;

  createdAt?: Date;
  updatedAt?: Date;
}
export type ApiTokenDocument = HydratedDocument<ApiTokenRecord>;
export const ApiTokenSchema = SchemaFactory.createForClass(ApiTokenRecord);
ApiTokenSchema.index({ prefix: 1, revoked: 1 });
