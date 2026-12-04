import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsString } from 'class-validator';

export class DeleteManyDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  ids: string[];
}

/** Kept for backwards compatibility with existing imports. */
export class DeleteVideosDto extends DeleteManyDto {}
