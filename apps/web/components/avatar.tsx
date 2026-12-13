'use client';

import {
  Avatar as AvatarRoot,
  AvatarBadge,
  AvatarFallback,
  AvatarImage,
} from '@/components/ui/avatar';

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
    <AvatarRoot
      className="after:pointer-events-none"
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      aria-hidden="true"
    >
      {photo && <AvatarImage className="absolute inset-0" src={photo} alt="" />}
      <AvatarFallback className="bg-accent text-[length:inherit] font-semibold text-accent-foreground">
        {initials}
      </AvatarFallback>
      {online && <AvatarBadge />}
    </AvatarRoot>
  );
}
