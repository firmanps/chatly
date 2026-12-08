import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  MinLength,
  Min,
} from 'class-validator';

export class ListMessagesDto {
  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;

  @ApiPropertyOptional({
    description: 'Exclusive sequence cursor for older message history',
    maxLength: 19,
  })
  @IsOptional()
  @IsString()
  @Matches(/^(0|[1-9]\d*)$/)
  @MaxLength(19)
  before?: string;

  @ApiPropertyOptional({
    description: 'Exclusive sequence cursor for newer messages',
    maxLength: 19,
  })
  @IsOptional()
  @IsString()
  @Matches(/^(0|[1-9]\d*)$/)
  @MaxLength(19)
  afterSequence?: string;
}

export class SearchMessagesDto extends OmitType(ListMessagesDto, [
  'afterSequence',
] as const) {
  @ApiProperty({ minLength: 3, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  q!: string;
}
