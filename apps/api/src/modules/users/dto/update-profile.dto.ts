import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  normalizeUsername,
  usernameMessage,
  usernamePattern,
} from '../../../common/username';

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Budi Santoso', maxLength: 50 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name?: string;

  @ApiPropertyOptional({ example: 'budi_santoso', minLength: 3, maxLength: 40 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => normalizeUsername(value))
  @IsString()
  @Matches(usernamePattern, { message: usernameMessage })
  username?: string;
}
