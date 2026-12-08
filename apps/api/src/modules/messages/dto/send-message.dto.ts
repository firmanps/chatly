import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class EditMessageDto {
  @ApiProperty({ example: 'Halo, apa kabar?', maxLength: 4000 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(4000)
  content!: string;
}

export class SendMessageDto extends EditMessageDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clientMessageId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsUUID()
  replyToId?: string;
}
