import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsUUID, ValidateIf } from 'class-validator';

const actions = ['archive', 'unarchive', 'delete'] as const;

export class ConversationStateDto {
  @ApiProperty({ enum: actions })
  @IsIn(actions)
  action: (typeof actions)[number];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Account displayed by the client. When supplied, it must match the authenticated account.',
  })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsUUID()
  accountId?: string;
}
