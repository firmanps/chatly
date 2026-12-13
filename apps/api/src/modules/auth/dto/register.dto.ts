import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  normalizeUsername,
  usernameMessage,
  usernamePattern,
} from '../../../common/username';

export class RegisterDto {
  @ApiProperty({ example: 'Budi Santoso' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @ApiProperty({ example: 'budi_santoso', minLength: 3, maxLength: 40 })
  @Transform(({ value }: { value: unknown }) => normalizeUsername(value))
  @IsString()
  @Matches(usernamePattern, { message: usernameMessage })
  username: string;

  @ApiProperty({ example: 'budi@gmail.com' })
  @IsEmail()
  @MaxLength(254)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email: string;

  @ApiProperty({
    example: 'Password123!',
    minLength: 8,
    writeOnly: true,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password: string;
}
