import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';
import { ConversationRole } from '../../../generated/prisma/enums';

export const maxGroupMembers = 100;

export class RenameGroupDto {
  @ApiProperty({ minLength: 1, maxLength: 100 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(1, 100)
  name!: string;
}

export class CreateGroupDto extends RenameGroupDto {
  @ApiProperty({ type: [String], maxItems: maxGroupMembers - 1 })
  @IsArray()
  @ArrayMaxSize(maxGroupMembers - 1)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  memberIds!: string[];
}

export class GroupUserDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;
}

export class GroupRoleDto {
  @ApiProperty({ enum: ConversationRole })
  @IsEnum(ConversationRole)
  role!: ConversationRole;
}
