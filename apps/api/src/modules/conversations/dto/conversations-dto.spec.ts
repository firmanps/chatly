import { ValidationPipe } from '@nestjs/common';
import { CreateDirectConversationDto } from './create-direct-conversation.dto';
import { ListConversationsDto } from './list-conversations.dto';

jest.mock('@nestjs/swagger', () => ({
  ApiProperty: () => () => undefined,
  ApiPropertyOptional: () => () => undefined,
}));

describe('Conversations DTO validation', () => {
  const strictValidation = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  it('accepts a UUID recipient and rejects malformed or extra fields', async () => {
    const metadata = {
      type: 'body',
      metatype: CreateDirectConversationDto,
      data: '',
    } as const;
    await expect(
      strictValidation.transform(
        { recipientId: '00000000-0000-4000-8000-000000000001' },
        metadata,
      ),
    ).resolves.toMatchObject({
      recipientId: '00000000-0000-4000-8000-000000000001',
    });
    await expect(
      strictValidation.transform({ recipientId: 'not-a-uuid' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      strictValidation.transform(
        {
          recipientId: '00000000-0000-4000-8000-000000000001',
          userId: '00000000-0000-4000-8000-000000000002',
        },
        metadata,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('transforms and bounds conversation pagination inputs', async () => {
    const metadata = {
      type: 'query',
      metatype: ListConversationsDto,
      data: '',
    } as const;
    await expect(
      strictValidation.transform({ limit: '25' }, metadata),
    ).resolves.toMatchObject({ limit: 25 });
    await expect(
      strictValidation.transform({ limit: '51' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
  });
});
