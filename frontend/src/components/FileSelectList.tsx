import { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { clsx } from 'clsx';
import type { StoredFile } from '../lib/types';
import { formatBytes, kindLabelLong } from '../lib/format';
import { FileIcon } from './FileIcon';

interface FileSelectListProps {
  files: StoredFile[];
  selectedIds: number[];
  onToggle: (id: number) => void;
  multiple?: boolean;
  emptyMessage?: string;
  maxHeightClass?: string;
}

export function FileSelectList({
  files,
  selectedIds,
  onToggle,
  multiple = true,
  emptyMessage = 'No matching files in your library yet.',
  maxHeightClass = 'max-h-[19rem]',
}: FileSelectListProps) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (file) => file.name.toLowerCase().includes(q) || (file.folder_name || '').toLowerCase().includes(q),
    );
  }, [files, query]);

  if (files.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-line px-5 py-8 text-center text-sm text-muted">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div>
      {files.length > 5 && (
        <div className="relative mb-2.5">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter files…"
            className="field py-2 pl-9"
            aria-label="Filter files"
          />
        </div>
      )}
      <div className={clsx('scrollbar-slim space-y-1.5 overflow-y-auto pr-1', maxHeightClass)}>
        {filtered.length === 0 && (
          <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-muted">
            No files match “{query}”.
          </p>
        )}
        {filtered.map((file) => {
          const index = selectedIds.indexOf(file.id);
          const selected = index >= 0;
          return (
            <button
              key={file.id}
              type="button"
              onClick={() => onToggle(file.id)}
              aria-pressed={selected}
              className={clsx(
                'flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-all active:scale-[0.995]',
                selected
                  ? 'border-brand/60 bg-brand-soft/70 shadow-[inset_0_0_0_1px_rgb(var(--c-brand)/0.25)]'
                  : 'border-line bg-surface hover:border-ink/20 hover:bg-raised',
              )}
            >
              <FileIcon kind={file.kind} extension={file.extension} size={38} showLabel={false} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-bold text-ink">{file.name}</span>
                <span className="mt-0.5 block truncate text-xs text-muted">
                  {kindLabelLong(file.kind, file.extension)} · {formatBytes(file.size)}
                  {file.folder_name ? ` · ${file.folder_name}` : ''}
                </span>
              </span>
              {multiple ? (
                <span
                  className={clsx(
                    'grid h-6 w-6 shrink-0 place-items-center rounded-full border text-[11px] font-extrabold transition-colors',
                    selected
                      ? 'border-brand bg-brand text-brand-fg'
                      : 'border-line bg-surface text-transparent',
                  )}
                >
                  {selected ? index + 1 : <Check className="h-3.5 w-3.5" />}
                </span>
              ) : (
                <span
                  className={clsx(
                    'grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 transition-colors',
                    selected ? 'border-brand bg-brand text-brand-fg' : 'border-line bg-surface',
                  )}
                >
                  {selected && <span className="h-1.5 w-1.5 rounded-full bg-brand-fg" />}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {multiple && selectedIds.length > 0 && (
        <p className="mt-2.5 text-xs font-medium text-muted">
          {selectedIds.length} selected · order of selection is preserved
        </p>
      )}
    </div>
  );
}
