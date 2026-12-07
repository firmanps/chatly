import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { UsersRateLimitService } from './users-rate-limit.service';

const publicUserSelect = {
  id: true,
  name: true,
  avatar: true,
} satisfies Prisma.UserSelect;

export interface PublicUser {
  id: string;
  name: string;
  avatar: string | null;
}

interface SearchCursor {
  name: string;
  id: string;
}

export interface SearchUsersResult {
  items: PublicUser[];
  nextCursor: string | null;
  hasMore: boolean;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: UsersRateLimitService,
  ) {}

  async updateProfile(userId: string, name: string): Promise<PublicUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: { name },
      select: publicUserSelect,
    });
  }

  async search(
    userId: string,
    query: string,
    limit: number,
    cursor: string | undefined,
    ip: string | undefined,
  ): Promise<SearchUsersResult> {
    await this.rateLimit.checkSearch(userId, ip);

    const position = cursor ? this.decodeCursor(cursor) : undefined;
    const where: Prisma.UserWhereInput = {
      emailVerifiedAt: { not: null },
      id: { not: userId },
      name: { contains: query, mode: 'insensitive' },
      ...(position && {
        OR: [
          { name: { gt: position.name } },
          { name: position.name, id: { gt: position.id } },
        ],
      }),
    };

    const rows = await this.prisma.user.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit + 1,
      select: publicUserSelect,
    });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const lastItem = items.at(-1);

    return {
      items,
      hasMore,
      nextCursor:
        hasMore && lastItem
          ? this.encodeCursor({ name: lastItem.name, id: lastItem.id })
          : null,
    };
  }

  async findPublicProfile(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, emailVerifiedAt: { not: null } },
      select: publicUserSelect,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  private encodeCursor(cursor: SearchCursor): string {
    return Buffer.from(JSON.stringify(cursor)).toString('base64url');
  }

  private decodeCursor(cursor: string): SearchCursor {
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(cursor, 'base64url').toString('utf8'),
      );
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'name' in parsed &&
        typeof parsed.name === 'string' &&
        parsed.name.length > 0 &&
        parsed.name.length <= 50 &&
        'id' in parsed &&
        typeof parsed.id === 'string' &&
        isUUID(parsed.id)
      ) {
        return { name: parsed.name, id: parsed.id };
      }
    } catch {
      throw new BadRequestException('Invalid search cursor');
    }
    throw new BadRequestException('Invalid search cursor');
  }
}
