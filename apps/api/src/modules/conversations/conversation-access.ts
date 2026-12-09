import { NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';

export async function lockGroup(
  transaction: Prisma.TransactionClient,
  conversationId: string,
  mode: 'read' | 'write',
) {
  const clause =
    mode === 'write' ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`;
  const [group] = await transaction.$queryRaw<{ lastSequence: bigint }[]>`
    SELECT last_sequence AS "lastSequence" FROM conversations
    WHERE id = ${conversationId}::uuid AND type = 'GROUP'
    ${clause}
  `;
  return group;
}

export async function requireActiveMember(
  client: Prisma.TransactionClient,
  conversationId: string,
  userId: string,
) {
  const member = await client.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId }, leftAt: null },
    select: {
      id: true,
      joinedAfterSequence: true,
      clearedThroughSequence: true,
      role: true,
    },
  });
  if (!member) throw new NotFoundException('Conversation not found');
  const { joinedAfterSequence, clearedThroughSequence } = member;
  return {
    ...member,
    visibleAfterSequence:
      clearedThroughSequence != null &&
      clearedThroughSequence > joinedAfterSequence
        ? clearedThroughSequence
        : joinedAfterSequence,
  };
}
