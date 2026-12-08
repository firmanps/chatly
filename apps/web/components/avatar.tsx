export function Avatar({
  name,
  size = 48,
  online,
  photo,
}: {
  name: string;
  size?: number;
  online?: boolean;
  photo?: string;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
  return (
    <div
      className="avatar"
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden="true"
    >
      {photo ? (
        <div
          className="avatar-photo"
          style={{ backgroundImage: `url("${photo}")` }}
        />
      ) : (
        initials
      )}
      {online && <span className="online" />}
    </div>
  );
}
