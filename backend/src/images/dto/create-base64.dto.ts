import { IsOptional, IsString, MinLength } from 'class-validator';

export class CreateBase64Dto {
  @IsString()
  @MinLength(1)
  name: string;

  @IsOptional()
  @IsString()
  data?: string;

  @IsString()
  @MinLength(8)
  imageBase64: string;
}
