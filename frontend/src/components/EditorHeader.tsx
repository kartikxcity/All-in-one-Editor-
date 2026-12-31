import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { StoredFile } from '../lib/types';
import { FileIcon } from './FileIcon';

interface EditorHeaderProps {
  file: StoredFile;
  status?: ReactNode;
  actions?: ReactNode;
  leading?: ReactNode;
}

export function EditorHeader({ file, status, actions, leading }: EditorHeaderProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-surface/90 backdrop-blur-xl">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-5 sm:py-3">
        <Link
          to="/"
          className="icon-btn -ml-1 h-10 w-10"
          aria-label="Back to files"
          title="Back to files"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <FileIcon kind={file.kind} extension={file.extension} size={36} showLabel={false} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-bold leading-tight text-ink sm:text-[15px]" title={file.name}>
            {file.name}
          </h1>
          <div className="mt-0.5 flex min-h-[18px] items-center gap-1.5 text-xs text-muted">{status}</div>
        </div>
        {leading}
        {actions && <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">{actions}</div>}
      </div>
    </header>
  );
}
