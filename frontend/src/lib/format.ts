import type { FileKind } from './types';

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  const digits = index === 0 ? 0 : value >= 100 ? 0 : decimals;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function parseDate(iso: string): Date {
  return new Date(iso);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86_400_000);
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (diffDays === 0) return `Today, ${time}`;
  if (diffDays === 1) return `Yesterday, ${time}`;
  if (diffDays > 1 && diffDays < 7) return `${date.toLocaleDateString(undefined, { weekday: 'long' })}, ${time}`;
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function formatDateLong(date: Date): string {
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

export function kindLabel(kind: FileKind, extension?: string): string {
  switch (kind) {
    case 'doc':
      return 'Word';
    case 'pdf':
      return 'PDF';
    case 'image':
      return extension ? extension.toUpperCase() : 'Image';
    case 'text':
      if (extension === 'md' || extension === 'markdown') return 'Markdown';
      return 'Text';
    default:
      return 'File';
  }
}

export function kindLabelLong(kind: FileKind, extension?: string): string {
  switch (kind) {
    case 'doc':
      return 'Word document';
    case 'pdf':
      return 'PDF document';
    case 'image':
      return `${(extension || 'image').toUpperCase()} image`;
    case 'text':
      return extension === 'md' || extension === 'markdown' ? 'Markdown file' : 'Plain text file';
    default:
      return 'File';
  }
}

export function splitName(name: string): { stem: string; ext: string } {
  const index = name.lastIndexOf('.');
  if (index <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, index), ext: name.slice(index) };
}

export function editorRoute(kind: FileKind): string {
  switch (kind) {
    case 'doc':
    case 'text':
      return 'doc';
    case 'pdf':
      return 'pdf';
    case 'image':
      return 'image';
    default:
      return 'doc';
  }
}

export function uid(prefix = 'id'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`;
}
