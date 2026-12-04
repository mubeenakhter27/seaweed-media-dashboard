import { Type } from 'class-transformer';
import {
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';

export class InitVideoDto {
  /** Display name for the dashboard. */
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  name: string;

  /** Store/camera/job path, e.g. "store-12/cam-3/job-881". Used as the S3 folder and for filtering. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  mlJobId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  originalName?: string;

  /** Defaults to video/mp4. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  contentType?: string;

  /** Ignored. Live recordings do not know the final size at init. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  size?: number;

  /**
   * Target folder. Only used for dashboard uploads by the super admin;
   * ML tokens always upload into their own folder.
   */
  @IsOptional()
  @IsString()
  @MaxLength(63)
  prefix?: string;

  /**
   * Optional webhook. When the video becomes ready, the server POSTs
   * {"event":"video.ready","video":{...}} here, retrying with backoff on failure.
   */
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true, require_tld: false })
  @MaxLength(2000)
  callbackUrl?: string;
}
