import { ArrayNotEmpty, IsArray, IsString } from 'class-validator';

export class DeleteVideosDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  ids: string[];
}
