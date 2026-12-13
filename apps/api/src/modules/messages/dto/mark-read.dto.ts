import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class MarkReadDto {
  @ApiProperty({ example: '42', type: String })
  @IsString()
  @MaxLength(19)
  @Matches(/^[1-9]\d*$/)
  sequence!: string;
}
