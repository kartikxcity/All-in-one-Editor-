import { clsx } from 'clsx';

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={clsx('h-9 w-9', className)} aria-hidden="true">
      <defs>
        <linearGradient id="aio-logo-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#218672" />
          <stop offset="1" stopColor="#0e4b3f" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="17" fill="url(#aio-logo-grad)" />
      <path
        d="M21 15h16l8 8v24a2 2 0 0 1-2 2H21a2 2 0 0 1-2-2V17a2 2 0 0 1 2-2Z"
        fill="#fbfaf6"
      />
      <path d="M37 15v8h8" fill="none" stroke="#c9e3da" strokeWidth="2.6" strokeLinejoin="round" />
      <path d="M25 31h14M25 37h14M25 43h9" stroke="#176b5b" strokeWidth="2.8" strokeLinecap="round" />
      <circle cx="45" cy="19" r="7" fill="#e8a85a" />
    </svg>
  );
}

export function Logo({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-2.5', className)}>
      <BrandMark />
      {!compact && (
        <span className="flex flex-col leading-none">
          <span className="text-[15px] font-extrabold tracking-[-0.02em] text-ink">All in One</span>
          <span className="mt-1 text-[9.5px] font-bold uppercase tracking-[0.26em] text-muted">Editor</span>
        </span>
      )}
    </span>
  );
}
