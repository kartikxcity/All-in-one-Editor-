import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  CalendarDays,
  Download,
  Folder as FolderIcon,
  FolderInput,
  GripVertical,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { clsx } from 'clsx';
import type { StoredFile } from '../lib/types';
import { formatBytes, formatDate, kindLabel } from '../lib/format';
import { FileIcon, kindTileClasses } from './FileIcon';

interface FileCardProps {
  file: StoredFile;
  canReorder: boolean;
  showFolder?: boolean;
  onOpen: (file: StoredFile) => void;
  onDownload: (file: StoredFile) => void;
  onRename: (file: StoredFile) => void;
  onMove: (file: StoredFile) => void;
  onDelete: (file: StoredFile) => void;
}

export function FileCard({ file, canReorder, showFolder, onOpen, onDownload, onRename, onMove, onDelete }: FileCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: file.id,
    disabled: !canReorder,
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 20 : undefined,
  };

  const runAction = (action: (file: StoredFile) => void) => {
    setMenuOpen(false);
    action(file);
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      role="button"
      tabIndex={0}
      aria-label={`Open ${file.name} in its editor`}
      onClick={() => onOpen(file)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen(file);
        }
      }}
      className={clsx(
        'group relative flex items-center gap-2 rounded-2xl border border-line bg-surface p-2.5 pr-1.5 shadow-card transition-[transform,border-color,box-shadow,opacity] duration-200 hover:-translate-y-0.5 hover:border-ink/15 hover:shadow-lift sm:gap-3 sm:p-3.5 sm:pr-3',
        isDragging && 'opacity-30',
      )}
    >
      {canReorder ? (
        <button
          type="button"
          className="flex h-11 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-faint transition-colors hover:bg-ink/[0.05] hover:text-muted active:cursor-grabbing sm:w-6"
          aria-label={`Drag to reorder ${file.name}`}
          title="Drag to reorder"
          onClick={(event) => event.stopPropagation()}
          {...attributes}
          {...listeners}
        >
          <GripVertical className="h-[18px] w-[18px]" />
        </button>
      ) : (
        <span className="w-1 shrink-0 sm:w-1.5" aria-hidden="true" />
      )}

      <FileIcon kind={file.kind} extension={file.extension} size={46} className="sm:hidden" />
      <FileIcon kind={file.kind} extension={file.extension} size={52} className="hidden sm:grid" />

      <div className="min-w-0 flex-1 pl-1 sm:pl-0.5">
        <p className="truncate text-[14.5px] font-bold leading-snug tracking-[-0.01em] text-ink sm:text-[15px]" title={file.name}>
          {file.name}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] font-medium text-muted sm:text-xs">
          <span
            className={clsx(
              'rounded-md px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase leading-none tracking-[0.07em]',
              kindTileClasses(file.kind),
            )}
          >
            {kindLabel(file.kind, file.extension)}
          </span>
          <span className="tabular-nums">{formatBytes(file.size)}</span>
          <span className="hidden h-1 w-1 rounded-full bg-faint/60 sm:inline-block" aria-hidden="true" />
          <span className="inline-flex items-center gap-1">
            <CalendarDays className="h-3 w-3 text-faint" />
            {formatDate(file.updated_at)}
          </span>
          {showFolder && (
            <>
              <span className="hidden h-1 w-1 rounded-full bg-faint/60 sm:inline-block" aria-hidden="true" />
              <span className="inline-flex max-w-[10rem] items-center gap-1 truncate">
                <FolderIcon className="h-3 w-3 shrink-0 text-faint" />
                <span className="truncate">{file.folder_name || 'Unfiled'}</span>
              </span>
            </>
          )}
        </div>
      </div>

      <div
        className="flex shrink-0 items-center gap-0.5"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        role="presentation"
      >
        <button
          type="button"
          className="icon-btn hidden h-9 w-9 sm:inline-flex"
          onClick={() => onDownload(file)}
          aria-label={`Download ${file.name}`}
          title="Download"
        >
          <Download className="h-[17px] w-[17px]" />
        </button>

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            className={clsx('icon-btn h-10 w-10 sm:h-9 sm:w-9', menuOpen && 'bg-ink/[0.06] text-ink')}
            onClick={() => setMenuOpen((value) => !value)}
            aria-label={`More actions for ${file.name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <MoreHorizontal className="h-[18px] w-[18px]" />
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-11 z-30 w-52 animate-scale-in rounded-2xl border border-line bg-surface p-1.5 shadow-pop"
            >
              <MenuItem icon={<Pencil className="h-4 w-4" />} label="Rename" onClick={() => runAction(onRename)} />
              <MenuItem icon={<FolderInput className="h-4 w-4" />} label="Move to folder…" onClick={() => runAction(onMove)} />
              <MenuItem icon={<Download className="h-4 w-4" />} label="Download" onClick={() => runAction(onDownload)} />
              <div className="my-1 border-t border-line" />
              <MenuItem
                icon={<Trash2 className="h-4 w-4" />}
                label="Delete"
                danger
                onClick={() => runAction(onDelete)}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={clsx(
        'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition-colors',
        danger ? 'text-clay hover:bg-clay-soft' : 'text-ink hover:bg-ink/[0.05]',
      )}
    >
      {icon}
      {label}
    </button>
  );
}

export function FileCardPreview({ file }: { file: StoredFile }) {
  return (
    <div className="flex w-[min(32rem,calc(100vw-2rem))] items-center gap-3 rounded-2xl border border-brand/40 bg-surface p-3.5 shadow-lift ring-4 ring-brand/10">
      <GripVertical className="h-5 w-5 shrink-0 text-faint" />
      <FileIcon kind={file.kind} extension={file.extension} size={44} showLabel={false} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-ink">{file.name}</p>
        <p className="text-xs text-muted">
          {kindLabel(file.kind, file.extension)} · {formatBytes(file.size)}
        </p>
      </div>
    </div>
  );
}
