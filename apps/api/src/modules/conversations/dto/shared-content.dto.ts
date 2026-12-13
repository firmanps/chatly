import { OmitType } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { ListMessagesDto } from '../../messages/dto/list-messages.dto';

export class SharedContentDto extends OmitType(ListMessagesDto, [
  'afterSequence',
] as const) {
  @IsIn(['photos', 'links'])
  kind!: 'photos' | 'links';
}
