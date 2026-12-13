export type ChatMessage = {
  id: string;
  conversationId: string;
  clientMessageId: string;
  senderId: string;
  sequence: string;
  type: 'TEXT' | 'IMAGE';
  content: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  replyToId?: string | null;
  replyTo?: { id: string; senderId: string; deletedAt: string | null } | null;
  attachment?: {
    id: string;
    mimeType: string;
    sizeBytes: number;
    width: number;
    height: number;
    url: string;
  } | null;
};

export type TextPayload = { clientMessageId: string; content: string; replyToId?: string };
export type ImagePayload = {
  clientMessageId: string;
  file: File;
  previewUrl: string;
  replyToId?: string;
};
export type ReadPointer = { userId: string; sequence: string };
export type ReadReceipt = ReadPointer & { conversationId: string };

export function compareSequence(left: string, right: string) {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

export function mergeReadPointer(pointers: Record<string, string>, { userId, sequence }: ReadPointer) {
  const previous = pointers[userId];
  if (previous !== undefined && compareSequence(sequence, previous) <= 0) return pointers;
  return { ...pointers, [userId]: sequence };
}

function messageKey(message: ChatMessage) {
  return `${message.conversationId}:${message.senderId}:${message.clientMessageId}`;
}

function version(message: ChatMessage) {
  return message.deletedAt ?? message.editedAt ?? message.createdAt;
}

export function mergeMessages(...sources: ReadonlyArray<readonly ChatMessage[]>) {
  const records = new Map<string, ChatMessage>();
  const ids = new Map<string, string>();
  for (const messages of sources) {
    for (const message of messages) {
      const key = ids.get(message.id) ?? messageKey(message);
      const current = records.get(key);
      ids.set(message.id, key);
      if (current?.deletedAt && !message.deletedAt) continue;
      if (!current || (message.deletedAt && !current.deletedAt) || version(message) >= version(current)) {
        records.set(key, message);
      }
    }
  }
  return [...records.values()].sort((a, b) => compareSequence(a.sequence, b.sequence));
}

export function asTextPayload(content: string, replyToId?: string): TextPayload | null {
  const text = content.trim();
  if (!text || Array.from(text).length > 4000) return null;
  return { clientMessageId: crypto.randomUUID(), content: text, ...(replyToId && { replyToId }) };
}

export function attachmentSource(message: ChatMessage) {
  const attachment = message.attachment;
  const expected = `/conversations/${message.conversationId}/attachments/${attachment?.id ?? ''}`;
  if (!attachment || attachment.url !== expected) return null;
  return `/api${expected}`;
}
