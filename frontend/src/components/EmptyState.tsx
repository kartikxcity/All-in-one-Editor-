import type { ReactNode } from 'react';
import { FolderOpen, SearchX } from 'lucide-react';

interface EmptyStateProps {
  variant?: 'folder' | 'search';
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ variant = 'folder', title, description, action }: EmptyStateProps) {
  const Icon = variant === 'search' ? SearchX : FolderOpen;
  return (
    <div className="dots-bg flex flex-col items-center justify-center rounded-[1.75rem] border border-dashed border-line px-6 py-16 text-center sm:py-20">
      <div className="grid h-16 w-16 place-items-center rounded-2xl border border-line bg-surface text-brand shadow-card">
        <Icon className="h-7 w-7" strokeWidth={1.7} />
      </div>
      <h3 className="mt-5 font-display text-2xl font-semibold tracking-[-0.015em] text-ink">{title}</h3>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">{description}</p>
      {action && <div className="mt-6 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
