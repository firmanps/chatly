import { ConflictException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';

export async function activateAsset(
  transaction: Prisma.TransactionClient,
  id: string,
  restricted: boolean,
) {
  const result = await transaction.mediaAsset.updateMany({
    where: {
      id,
      restricted,
      state: 'PENDING',
      cleanupAfter: { gt: new Date() },
    },
    data: { state: 'ACTIVE', cleanupAfter: null },
  });
  if (!result.count) throw new ConflictException('Image upload has expired');
}

export async function retireAsset(
  transaction: Prisma.TransactionClient,
  id: string,
) {
  await transaction.mediaAsset.updateMany({
    where: { id, state: 'ACTIVE' },
    data: { state: 'DELETING', cleanupAfter: new Date() },
  });
}
