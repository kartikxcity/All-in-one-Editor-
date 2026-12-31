import { Loader2 } from 'lucide-react';
import { clsx } from 'clsx';

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-muted" role="status" aria-label={label || 'Loading'}>
      <Loader2 className={clsx('h-4 w-4 animate-spin', className)} />
      {label && <span className="text-sm">{label}</span>}
    </span>
  );
}

export function PageLoader({ label = 'Opening your workspace…' }: { label?: string }) {
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-muted">
      <div className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-soft text-brand">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
      <p className="text-sm font-medium">{label}</p>
    </div>
  );
}
