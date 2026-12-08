import { Injectable } from '@nestjs/common';

type Revocation =
  { type: 'session'; sessionId: string } | { type: 'user'; userId: string };

type Listener = (revocation: Revocation) => void;

@Injectable()
export class SessionRevocationNotifier {
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  revokeSession(sessionId: string): void {
    this.publish({ type: 'session', sessionId });
  }

  revokeUser(userId: string): void {
    this.publish({ type: 'user', userId });
  }

  private publish(revocation: Revocation): void {
    for (const listener of this.listeners) listener(revocation);
  }
}
