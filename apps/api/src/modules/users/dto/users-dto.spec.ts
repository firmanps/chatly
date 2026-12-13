import { ValidationPipe } from '@nestjs/common';
import { SearchUsersDto } from './search-users.dto';
import { UpdateProfileDto } from './update-profile.dto';

jest.mock('@nestjs/swagger', () => ({
  ApiProperty: () => () => undefined,
  ApiPropertyOptional: () => () => undefined,
}));

describe('Users DTO validation', () => {
  const strictValidation = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  it('trims profile names and rejects blank names or extra fields', async () => {
    const metadata = {
      type: 'body',
      metatype: UpdateProfileDto,
      data: '',
    } as const;
    await expect(
      strictValidation.transform(
        { name: '  Budi  ', username: 'Budi_123' },
        metadata,
      ),
    ).resolves.toMatchObject({ name: 'Budi', username: 'budi_123' });
    await expect(
      strictValidation.transform({ username: 'Budi 123' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      strictValidation.transform({ name: '   ' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      strictValidation.transform(
        { name: 'Budi', email: 'new@example.com' },
        metadata,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('trims and validates search terms and parses a bounded page size', async () => {
    const metadata = {
      type: 'query',
      metatype: SearchUsersDto,
      data: '',
    } as const;
    await expect(
      strictValidation.transform({ q: '  @AnDi ', limit: '25' }, metadata),
    ).resolves.toMatchObject({ q: 'andi', limit: 25 });
    await expect(
      strictValidation.transform({ q: 'a', limit: '51' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      strictValidation.transform({ q: 'andi', extra: 'ignored' }, metadata),
    ).rejects.toMatchObject({ status: 400 });
  });
});
