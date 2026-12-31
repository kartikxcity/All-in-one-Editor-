import { FileImage, FileText, FileType2, Hash, type LucideIcon } from 'lucide-react';
import { clsx } from 'clsx';
import type { FileKind } from '../lib/types';
import { kindLabel } from '../lib/format';

const STYLES: Record<FileKind, { tile: string; icon: LucideIcon }> = {
  pdf: {
    tile: 'bg-[#fbe5df] text-[#b5472a] dark:bg-[#3c2119] dark:text-[#f29c82]',
    icon: FileText,
  },
  doc: {
    tile: 'bg-[#e3ecfa] text-[#2d5ea8] dark:bg-[#172941] dark:text-[#8fb9f5]',
    icon: FileType2,
  },
  text: {
    tile: 'bg-[#f5ecd6] text-[#956617] dark:bg-[#372b15] dark:text-[#ecc17c]',
    icon: Hash,
  },
  image: {
    tile: 'bg-[#dff0e9] text-[#176b5b] dark:bg-[#14372f] dark:text-[#78d4bc]',
    icon: FileImage,
  },
};

interface FileIconProps {
  kind: FileKind;
  extension?: string;
  size?: number;
  className?: string;
  showLabel?: boolean;
}

export function FileIcon({ kind, extension, size = 48, className, showLabel = true }: FileIconProps) {
  const style = STYLES[kind] || STYLES.text;
  const Icon = style.icon;
  const label = kindLabel(kind, extension).toUpperCase();
  const iconSize = Math.round(size * 0.44);

  return (
    <div
      className={clsx('relative grid shrink-0 place-items-center rounded-[1.05rem]', style.tile, className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Icon style={{ width: iconSize, height: iconSize }} strokeWidth={1.9} />
      {showLabel && size >= 40 && (
        <span
          className={clsx(
            'absolute -bottom-1.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-surface px-1.5 py-px text-[8px] font-extrabold leading-[1.35] tracking-[0.07em] shadow-sm',
            kind === 'pdf'
              ? 'text-clay'
              : kind === 'doc'
                ? 'text-[#2d5ea8] dark:text-[#8fb9f5]'
                : kind === 'image'
                  ? 'text-brand'
                  : 'text-gold',
          )}
        >
          {label.length > 8 ? extension?.toUpperCase() || label.slice(0, 4) : label}
        </span>
      )}
    </div>
  );
}

export function kindTileClasses(kind: FileKind): string {
  return STYLES[kind]?.tile || STYLES.text.tile;
}
