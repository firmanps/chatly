export const demoPeople = [
  { id: 'maya', name: 'Maya Chen', email: 'maya@example.com', online: true },
  { id: 'alex', name: 'Alex Rivera', email: 'alex@example.com', online: false },
  { id: 'sam', name: 'Sam Wilson', email: 'sam@example.com', online: true },
];

export function timeLabel(date: string) {
  return new Date(date).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}
