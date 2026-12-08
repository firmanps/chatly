import { Injectable } from '@nestjs/common';

export interface GroupChange {
  conversationId: string;
  revokedUserId?: string;
}

@Injectable()
export class GroupEventsService {
  private listener?: (event: GroupChange) => Promise<void>;

  subscribe(listener: (event: GroupChange) => Promise<void>) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }

  async publish(event: GroupChange): Promise<void> {
    await this.listener?.(event);
  }
}
