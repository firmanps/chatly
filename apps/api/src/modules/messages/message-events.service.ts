import { Injectable } from '@nestjs/common';
import type { MessageView } from './messages.service';

export type MessageEvent =
  | {
      name: 'message:new' | 'message:updated' | 'message:deleted';
      data: MessageView;
    }
  | {
      name: 'message:read';
      data: { conversationId: string; userId: string; sequence: string };
    }
  | {
      name: 'message:hidden';
      data: { conversationId: string; userId: string; messageId: string };
    }
  | {
      name: 'conversation:state';
      data: { conversationId: string; userId: string };
    };

@Injectable()
export class MessageEventsService {
  private listener?: (event: MessageEvent) => void;

  subscribe(listener: (event: MessageEvent) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }

  publish(event: MessageEvent): void {
    this.listener?.(event);
  }
}
