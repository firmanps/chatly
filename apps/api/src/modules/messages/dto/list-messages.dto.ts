import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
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
