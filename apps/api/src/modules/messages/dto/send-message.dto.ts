import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class SendMessageDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  clientMessageId!: string;

  @ApiProperty({ example: 'Halo, apa kabar?', maxLength: 4000 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(4000)
  content!: string;
}
