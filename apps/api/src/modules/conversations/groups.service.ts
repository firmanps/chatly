import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { ConversationRole } from '../../generated/prisma/enums';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ImageStorageService } from '../../infrastructure/storage/image-storage.service';
import {
  activateAsset,
  retireAsset,
} from '../../infrastructure/storage/media-asset-state';
import { lockGroup, requireActiveMember } from './conversation-access';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import { maxGroupMembers } from './dto/group-conversation.dto';
import { GroupEventsService } from './group-events.service';

type GroupCommand =
  | { kind: 'rename'; name: string }
  | { kind: 'add'; userId: string }
  | { kind: 'remove'; userId: string }
  | { kind: 'leave' }
  | { kind: 'role'; userId: string; role: ConversationRole };

@Injectable()
export class GroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: GroupEventsService,
    private readonly rateLimit: ConversationsRateLimitService,
    private readonly images: ImageStorageService,
  ) {}

  async create(
    creatorId: string,
    name: string,
    memberIds: string[],
    ip?: string,
  ) {
    await this.rateLimit.checkCreateDirect(creatorId, ip);
    const normalized = memberIds.map((id) => id.toLowerCase());
    const members = [...new Set(normalized)];
    if (members.includes(creatorId) || members.length !== normalized.length) {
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
                { userId: creatorId, role: 'ADMIN' },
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
    const result = await this.prisma.$transaction(
      async (transaction) => {
        // Serialize authorization and membership changes with other group writes.
        const group = await lockGroup(transaction, id, 'write');
        if (!group) throw new NotFoundException('Group not found');
        const actor = await requireActiveMember(transaction, id, actorId);
        if (command.kind === 'leave') {
          await this.depart(transaction, id, actor);
          return { changed: true, revokedUserId: actorId };
        }
        if (actor.role !== 'ADMIN') {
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
          select: { id: true, role: true, leftAt: true, joinedAt: true },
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
            joinedAt: new Date(
              Math.max(Date.now(), (target?.joinedAt.getTime() ?? 0) + 1),
            ),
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
        if (command.kind === 'remove') {
          await this.depart(transaction, id, target);
          return { changed: true, revokedUserId: targetId };
        }
        if (target.role === command.role) return { changed: false };
        if (
          command.role === 'MEMBER' &&
          !(await this.hasOtherAdmin(transaction, id, target.id))
        ) {
          throw new ConflictException('The group must have at least one admin');
        }
        await transaction.conversationMember.update({
          where: { id: target.id },
          data: { role: command.role },
        });
        return { changed: true };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    if (result.changed)
      await this.events.publish({
        conversationId: id,
        revokedUserId: result.revokedUserId,
      });
    return { conversationId: id, changed: result.changed };
  }

  async changeAvatar(
    conversationId: string,
    actorId: string,
    file?: Express.Multer.File,
  ) {
    const id = conversationId.toLowerCase();
    await this.prisma.$transaction(async (transaction) => {
      const group = await lockGroup(transaction, id, 'read');
      if (!group) throw new NotFoundException('Group not found');
      const actor = await requireActiveMember(transaction, id, actorId);
      if (actor.role !== 'ADMIN')
        throw new ForbiddenException('Insufficient group permissions');
    });

    const image = await this.images.prepare(file, actorId, false);
    const asset = await this.images.stage(image.bytes, false);
    const group = await this.prisma.$transaction(async (transaction) => {
      const currentGroup = await lockGroup(transaction, id, 'write');
      if (!currentGroup) throw new NotFoundException('Group not found');
      const actor = await requireActiveMember(transaction, id, actorId);
      if (actor.role !== 'ADMIN')
        throw new ForbiddenException('Insufficient group permissions');
      const current = await transaction.conversation.findUnique({
        where: { id },
        select: { avatarAssetId: true },
      });
      if (!current) throw new NotFoundException('Group not found');

      await activateAsset(transaction, asset.id, false);
      const updated = await transaction.conversation.update({
        where: { id },
        data: { avatar: asset.url, avatarAssetId: asset.id },
        select: { id: true, avatar: true },
      });
      if (current.avatarAssetId)
        await retireAsset(transaction, current.avatarAssetId);
      return updated;
    });
    await this.events.publish({ conversationId: id });
    return { conversationId: group.id, avatar: group.avatar };
  }

  private async hasOtherAdmin(
    transaction: Prisma.TransactionClient,
    conversationId: string,
    memberId: string,
  ) {
    return transaction.conversationMember.findFirst({
      where: {
        conversationId,
        leftAt: null,
        role: 'ADMIN',
        id: { not: memberId },
      },
      select: { id: true },
    });
  }

  private async depart(
    transaction: Prisma.TransactionClient,
    conversationId: string,
    member: { id: string; role: ConversationRole },
  ) {
    await transaction.conversationMember.update({
      where: { id: member.id },
      data: { leftAt: new Date(), role: 'MEMBER' },
    });
    if (
      member.role !== 'ADMIN' ||
      (await this.hasOtherAdmin(transaction, conversationId, member.id))
    )
      return;

    const successor = await transaction.conversationMember.findFirst({
      where: { conversationId, leftAt: null, role: 'MEMBER' },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (successor) {
      await transaction.conversationMember.update({
        where: { id: successor.id },
        data: { role: 'ADMIN' },
      });
    }
  }
}
