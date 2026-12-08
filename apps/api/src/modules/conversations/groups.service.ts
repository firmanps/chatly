import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { lockGroup, requireActiveMember } from './conversation-access';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import { maxGroupMembers } from './dto/group-conversation.dto';
import { GroupEventsService } from './group-events.service';

type GroupCommand =
  | { kind: 'rename'; name: string }
  | { kind: 'add' | 'remove' | 'transfer'; userId: string }
  | { kind: 'leave' }
  | { kind: 'role'; userId: string; role: 'ADMIN' | 'MEMBER' };

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: GroupEventsService,
    private readonly rateLimit: ConversationsRateLimitService,
  ) {}

  async create(
    ownerId: string,
    name: string,
    memberIds: string[],
    ip?: string,
  ) {
    await this.rateLimit.checkCreateDirect(ownerId, ip);
    const normalized = memberIds.map((id) => id.toLowerCase());
    const members = [...new Set(normalized)];
    if (members.includes(ownerId) || members.length !== normalized.length) {
      throw new BadRequestException('Duplicate group member');
    }
    const group = await this.prisma.$transaction(async (transaction) => {
      const eligible = await transaction.user.count({
        where: { id: { in: members }, emailVerifiedAt: { not: null } },
      });
      if (eligible !== members.length)
        throw new NotFoundException('Group member not found');
      return transaction.conversation.create({
        data: {
          type: 'GROUP',
          name,
          members: {
            createMany: {
              data: [
                { userId: ownerId, role: 'OWNER' },
                ...members.map((userId) => ({ userId })),
              ],
            },
          },
        },
        select: { id: true, type: true, name: true },
      });
    });
    await this.events.publish({ conversationId: group.id });
    return group;
  }

  async change(conversationId: string, actorId: string, command: GroupCommand) {
    const id = conversationId.toLowerCase();
    const result = await this.prisma.$transaction(async (transaction) => {
      const group = await lockGroup(transaction, id, 'write');
      if (!group) throw new NotFoundException('Group not found');
      const actor = await requireActiveMember(transaction, id, actorId);
      if (command.kind === 'leave') {
        if (actor.role === 'OWNER')
          throw new ConflictException('Transfer ownership before leaving');
        await this.deactivate(transaction, actor.id);
        return { changed: true, revokedUserId: actorId };
      }
      if (
        actor.role === 'MEMBER' ||
        (actor.role !== 'OWNER' && ['role', 'transfer'].includes(command.kind))
      ) {
        throw new ForbiddenException('Insufficient group permissions');
      }
      if (command.kind === 'rename') {
        await transaction.conversation.update({
          where: { id },
          data: { name: command.name },
        });
        return { changed: true };
      }

      const targetId = command.userId.toLowerCase();
      const key = { conversationId: id, userId: targetId };
      const target = await transaction.conversationMember.findUnique({
        where: { conversationId_userId: key },
        select: { id: true, role: true, leftAt: true },
      });
      if (command.kind === 'add') {
        if (target && !target.leftAt) return { changed: false };
        const eligible = await transaction.user.findFirst({
          where: { id: targetId, emailVerifiedAt: { not: null } },
          select: { id: true },
        });
        if (!eligible) throw new NotFoundException('Group member not found');
        const occupied = await transaction.conversationMember.count({
          where: { conversationId: id, leftAt: null },
        });
        if (occupied >= maxGroupMembers)
          throw new ConflictException('Group member limit reached');
        const membership = {
          role: 'MEMBER' as const,
          joinedAfterSequence: group.lastSequence,
          lastReadSequence: group.lastSequence,
          joinedAt: new Date(),
          leftAt: null,
        };
        if (target) {
          await transaction.conversationMember.update({
            where: { id: target.id },
            data: membership,
          });
        } else {
          await transaction.conversationMember.create({
            data: { ...key, ...membership },
          });
        }
        return { changed: true };
      }
      if (!target || target.leftAt) {
        if (command.kind === 'remove') return { changed: false };
        throw new NotFoundException('Group member not found');
      }
      if (
        target.role === 'OWNER' ||
        (actor.role === 'ADMIN' && target.role !== 'MEMBER')
      ) {
        throw new ForbiddenException('Insufficient group permissions');
      }
      if (command.kind === 'remove') {
        await this.deactivate(transaction, target.id);
        return { changed: true, revokedUserId: targetId };
      }
      if (command.kind === 'role') {
        if (target.role === command.role) return { changed: false };
        await transaction.conversationMember.update({
          where: { id: target.id },
          data: { role: command.role },
        });
      } else {
        await transaction.conversationMember.update({
          where: { id: actor.id },
          data: { role: 'ADMIN' },
        });
        await transaction.conversationMember.update({
          where: { id: target.id },
          data: { role: 'OWNER' },
        });
      }
      return { changed: true };
    });
    if (result.changed)
      await this.events.publish({
        conversationId: id,
        revokedUserId: result.revokedUserId,
      });
    return { conversationId: id, changed: result.changed };
  }

  private async deactivate(transaction: Prisma.TransactionClient, id: string) {
    await transaction.conversationMember.update({
      where: { id },
      data: { leftAt: new Date(), role: 'MEMBER' },
    });
  }
}
