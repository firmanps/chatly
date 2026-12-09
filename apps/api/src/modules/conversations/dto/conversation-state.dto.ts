import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

const actions = ['archive', 'unarchive', 'delete'] as const;

export class ConversationStateDto {
  @ApiProperty({ enum: actions })
  @IsIn(actions)
  action: (typeof actions)[number];
}
