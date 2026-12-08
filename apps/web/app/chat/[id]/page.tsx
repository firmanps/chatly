import { Suspense } from 'react';
import { Conversation } from '@/app/chat-screens';

type ChatProps = { params: Promise<{ id: string }> };

async function Chat({ params }: ChatProps) {
  const { id } = await params;
  return <Conversation key={id} id={id} />;
}

export default function Page(props: ChatProps) {
  return <Suspense fallback={null}><Chat {...props} /></Suspense>;
}
