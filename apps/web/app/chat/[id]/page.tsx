import { Conversation } from '../../chat-screens';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Conversation key={id} id={id} />;
}
