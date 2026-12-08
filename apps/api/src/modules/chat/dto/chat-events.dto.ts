import {
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class ConversationRoomDto {
  @IsUUID()
  conversationId!: string;
}

export class ChatSendMessageDto extends ConversationRoomDto {
  @IsUUID()
  clientMessageId!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(4000)
  content!: string;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsUUID()
  replyToId?: string;
}

export class ChatDeleteMessageDto extends ConversationRoomDto {
  @IsUUID()
  messageId!: string;
}

export class ChatEditMessageDto extends ChatDeleteMessageDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(4000)
  content!: string;
}

export class ChatMarkReadDto extends ConversationRoomDto {
  @IsString()
  @MaxLength(19)
  @Matches(/^[1-9]\d*$/)
  sequence!: string;
}
