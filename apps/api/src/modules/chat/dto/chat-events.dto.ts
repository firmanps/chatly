import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';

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
}
