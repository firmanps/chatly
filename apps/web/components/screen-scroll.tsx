import type { ComponentProps } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

export function ScreenScroll({ className, ...props }: ComponentProps<'main'>) {
  return (
    <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block! [&_[data-slot=scroll-area-viewport]>div]:min-h-full">
      <main className={cn('min-h-full', className)} {...props} />
    </ScrollArea>
  );
}
