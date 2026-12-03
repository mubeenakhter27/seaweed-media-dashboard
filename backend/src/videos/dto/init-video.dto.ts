import { Type } from 'class-transformer';
import { IsNumber, IsOptional, IsString, MinLength } from 'class-validator';

export class InitVideoDto {
  @IsString()
  @MinLength(1)
  name: string;

  @IsOptional()
  @IsString()
  mlJobId?: string;

  @IsOptional()
  @IsString()
  originalName?: string;

  @IsOptional()
  @IsString()
  contentType?: string;

  // Ignored. Live recordings do not know the final size at init.
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  size?: number;
}
