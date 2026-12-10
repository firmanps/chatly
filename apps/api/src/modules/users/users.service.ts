import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { UsersRateLimitService } from './users-rate-limit.service';
import { usernamePattern } from '../../common/username';
import type { UpdateProfileDto } from './dto/update-profile.dto';

const publicUserSelect = {
  id: true,
  name: true,
  username: true,
  avatar: true,
} satisfies Prisma.UserSelect;

export interface PublicUser {
  id: string;
  name: string;
  username: string;
  avatar: string | null;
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

  async updateProfile(
    userId: string,
    { name, username }: UpdateProfileDto,
  ): Promise<PublicUser> {
    if (name === undefined && username === undefined)
      throw new BadRequestException('Provide a name or username');
    try {
      return await this.prisma.user.update({
        where: { id: userId },
        data: {
          ...(name !== undefined && { name }),
          ...(username !== undefined && { username }),
        },
        select: publicUserSelect,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Username is already taken');
      }
      throw error;
    }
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
      // Stored usernames are lowercase. LIKE can use the prefix index; "_" is literal here.
      username: {
        startsWith: query.toLowerCase().replace(/_/g, '\\_'),
        ...(position && { gt: position }),
      },
    };

    const rows = await this.prisma.user.findMany({
      where,
      orderBy: { username: 'asc' },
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
          ? Buffer.from(lastItem.username).toString('base64url')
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

  private decodeCursor(cursor: string): string {
    const username = Buffer.from(cursor, 'base64url').toString('utf8');
    if (
      usernamePattern.test(username) &&
      Buffer.from(username).toString('base64url') === cursor
    )
      return username;
    throw new BadRequestException('Invalid search cursor');
  }
}
