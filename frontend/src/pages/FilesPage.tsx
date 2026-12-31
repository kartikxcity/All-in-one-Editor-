import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent as ReactDragEvent,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { restrictToWindowEdges } from '@dnd-kit/modifiers';
import {
  AlertCircle,
  CloudUpload,
  Download,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Inbox,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { useWorkspace } from '../context/WorkspaceContext';
import { useToast } from '../context/ToastContext';
import {
  ApiError,
  createDocument,
  createFolder,
  deleteFile,
  deleteFolder,
  downloadFolderArchive,
  downloadFileById,
  listFiles,
  moveFile,
  renameFile,
  renameFolder,
  reorderFiles,
  uploadFiles,
} from '../lib/api';
import type { Folder as FolderType, StoredFile } from '../lib/types';
import { editorRoute, formatBytes, formatDateLong } from '../lib/format';
import { FileCard, FileCardPreview } from '../components/FileCard';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Spinner } from '../components/Spinner';

const ALLOWED_EXTENSIONS = new Set(['docx', 'txt', 'md', 'markdown', 'pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
const ACCEPT_ATTR = '.docx,.txt,.md,.markdown,.pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp';

type DocTemplateKey = 'blank' | 'meeting' | 'proposal' | 'notes' | 'resume';

const DOC_TEMPLATES: {
  key: DocTemplateKey;
  label: string;
  description: string;
  defaultTitle: string;
  html: string;
  markdown: string;
}[] = [
  {
    key: 'blank',
    label: 'Blank document',
    description: 'Start clean with an empty page',
    defaultTitle: 'Untitled document',
    html: '<p></p>',
    markdown: '',
  },
  {
    key: 'meeting',
    label: 'Meeting notes',
    description: 'Agenda, decisions, and action items checklist',
    defaultTitle: 'Meeting Notes',
    html:
      '<h1>Meeting Notes</h1>' +
      '<p><strong>Date:</strong> Today &nbsp;·&nbsp; <strong>Attendees:</strong> Team</p>' +
      '<h2>Agenda</h2><ul><li><p>Topic 1</p></li><li><p>Topic 2</p></li></ul>' +
      '<h2>Key Decisions</h2><div data-callout="note"><p><strong>Summary:</strong> Record key outcomes here.</p></div>' +
      '<h2>Action Items</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Follow up on deliverables</p></li><li data-type="taskItem" data-checked="false"><p>Share notes with stakeholders</p></li></ul>',
    markdown:
      '# Meeting Notes\n\n**Date:** Today · **Attendees:** Team\n\n## Agenda\n- Topic 1\n- Topic 2\n\n## Key Decisions\n> Summary: Record key outcomes here.\n\n## Action Items\n- [ ] Follow up on deliverables\n- [ ] Share notes with stakeholders\n',
  },
  {
    key: 'proposal',
    label: 'Project brief',
    description: 'Goals, milestones table, and scope overview',
    defaultTitle: 'Project Brief',
    html:
      '<h1>Project Brief</h1>' +
      '<p>Describe the objective, target audience, and expected impact.</p>' +
      '<h2>Goals &amp; Scope</h2><ul><li><p>Primary goal</p></li><li><p>Success metric</p></li></ul>' +
      '<h2>Milestones</h2><table><tbody><tr><th><p>Phase</p></th><th><p>Owner</p></th><th><p>Target Date</p></th></tr>' +
      '<tr><td><p>Discovery</p></td><td><p>TBD</p></td><td><p>Week 1</p></td></tr>' +
      '<tr><td><p>Delivery</p></td><td><p>TBD</p></td><td><p>Week 3</p></td></tr></tbody></table>',
    markdown:
      '# Project Brief\n\nDescribe the objective, target audience, and expected impact.\n\n## Goals & Scope\n- Primary goal\n- Success metric\n\n## Milestones\n| Phase | Owner | Target Date |\n| --- | --- | --- |\n| Discovery | TBD | Week 1 |\n| Delivery | TBD | Week 3 |\n',
  },
  {
    key: 'notes',
    label: 'Study notes',
    description: 'Structured headings, key concepts, and recap',
    defaultTitle: 'Study Notes',
    html:
      '<h1>Topic Title</h1>' +
      '<h2>Core Concepts</h2><p>Capture definitions and explanations here.</p>' +
      '<div data-callout="tip"><p><strong>Key Takeaway:</strong> Highlight the most important rule or formula.</p></div>' +
      '<h2>Practice Checklist</h2><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Review chapter summary</p></li></ul>',
    markdown:
      '# Topic Title\n\n## Core Concepts\nCapture definitions and explanations here.\n\n> **Key Takeaway:** Highlight the most important rule or formula.\n\n## Practice Checklist\n- [ ] Review chapter summary\n',
  },
  {
    key: 'resume',
    label: 'Resume / CV',
    description: 'Clean executive layout with experience & skills',
    defaultTitle: 'Resume',
    html:
      '<h1 style="text-align: center">Your Name</h1>' +
      '<p style="text-align: center">City, Country · email@example.com · +1 (000) 000-0000</p><hr>' +
      '<h2>Summary</h2><p>Concise overview of your experience, strengths, and focus areas.</p>' +
      '<h2>Experience</h2><p><strong>Role Title</strong> — Company Name (2024 – Present)</p>' +
      '<ul><li><p>Delivered measurable outcome with clear impact.</p></li></ul>' +
      '<h2>Skills</h2><p>Skill A · Skill B · Skill C</p>',
    markdown:
      '# Your Name\n\nCity, Country · email@example.com\n\n---\n\n## Summary\nConcise overview of your experience.\n\n## Experience\n**Role Title** — Company Name (2024 – Present)\n- Delivered measurable outcome.\n\n## Skills\nSkill A · Skill B · Skill C\n',
  },
];

type FolderDialogState =
  | { mode: 'create' }
  | { mode: 'rename'; folder: FolderType }
  | { mode: 'delete'; folder: FolderType }
  | null;

function FolderChip({
  to,
  active,
  icon,
  label,
  count,
}: {
  to: string;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: number;
}) {
  return (
    <Link
      to={to}
      className={clsx(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-[13px] font-semibold transition-colors',
        active
          ? 'border-brand bg-brand text-brand-fg'
          : 'border-line bg-surface text-muted hover:border-ink/20 hover:text-ink',
      )}
    >
      {icon}
      {label}
      {typeof count === 'number' && (
        <span className={clsx('text-[11px] font-bold', active ? 'text-brand-fg/70' : 'text-faint')}>{count}</span>
      )}
    </Link>
  );
}

export function FilesPage() {
  const { folders, stats, refreshFolders, refreshStats, refreshWorkspace } = useWorkspace();
  const toast = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const folderParam = searchParams.get('folder') || 'all';
  const isNumericFolder = /^\d+$/.test(folderParam);
  const activeFolder = isNumericFolder ? folders.find((folder) => String(folder.id) === folderParam) || null : null;
  const uploadFolderId = isNumericFolder ? Number(folderParam) : null;

  const [files, setFiles] = useState<StoredFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<{ count: number; percent: number } | null>(null);
  const [downloadingFolder, setDownloadingFolder] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [activeDragFile, setActiveDragFile] = useState<StoredFile | null>(null);

  // Dialogs
  const [folderDialog, setFolderDialog] = useState<FolderDialogState>(null);
  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);

  const [renameTarget, setRenameTarget] = useState<StoredFile | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  const [moveTarget, setMoveTarget] = useState<StoredFile | null>(null);
  const [moveValue, setMoveValue] = useState('root');
  const [moveBusy, setMoveBusy] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<StoredFile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [newDocOpen, setNewDocOpen] = useState(false);
  const [newDocName, setNewDocName] = useState('Untitled document');
  const [newDocFormat, setNewDocFormat] = useState<'docx' | 'md' | 'txt'>('docx');
  const [newDocTemplate, setNewDocTemplate] = useState<DocTemplateKey>('blank');
  const [newDocError, setNewDocError] = useState('');
  const [newDocBusy, setNewDocBusy] = useState(false);

  const isSearching = debouncedSearch.trim().length > 0;
  const showFolder = isSearching || folderParam === 'all';
  const canReorder = !isSearching && !loading && files.length > 1;

  const setParams = useCallback(
    (updates: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams);
      Object.entries(updates).forEach(([key, value]) => {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      });
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Folder change clears search and returns to the top of the list.
  useEffect(() => {
    setSearch('');
    setDebouncedSearch('');
  }, [folderParam]);

  // Debounce the search box.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 280);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Query-string actions coming from the sidebar / mobile nav.
  useEffect(() => {
    const wantsNewFolder = searchParams.get('newfolder') === '1';
    const wantsUpload = searchParams.get('upload') === '1';
    if (!wantsNewFolder && !wantsUpload) return;
    setParams({ newfolder: null, upload: null });
    if (wantsNewFolder) {
      setFolderName('');
      setFolderError('');
      setFolderDialog({ mode: 'create' });
    }
    if (wantsUpload) {
      window.setTimeout(() => fileInputRef.current?.click(), 60);
    }
  }, [searchParams, setParams]);

  // Load files for the active folder or search query.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    const params: { folder?: string; search?: string } = {};
    if (debouncedSearch.trim()) params.search = debouncedSearch.trim();
    else if (folderParam !== 'all') params.folder = folderParam;
    listFiles(params)
      .then((data) => {
        if (!cancelled) setFiles(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Could not load your files.');
        setFiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [folderParam, debouncedSearch, reloadKey]);

  const totalSize = useMemo(() => files.reduce((sum, file) => sum + file.size, 0), [files]);

  // -------------------------------------------------------------------------
  // Uploading
  // -------------------------------------------------------------------------
  const startUpload = useCallback(
    async (incoming: File[]) => {
      if (!incoming.length || uploading) return;
      const maxBytes = stats?.max_upload_bytes || 100 * 1024 * 1024;
      const valid: File[] = [];
      const rejected: string[] = [];
      for (const file of incoming) {
        const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
        if (!ALLOWED_EXTENSIONS.has(ext)) rejected.push(`${file.name} (unsupported type)`);
        else if (file.size > maxBytes) rejected.push(`${file.name} (over ${Math.round(maxBytes / (1024 * 1024))} MB)`);
        else valid.push(file);
      }
      if (rejected.length) {
        toast.error(
          'Some files were skipped',
          `${rejected.slice(0, 3).join(', ')}${rejected.length > 3 ? ` and ${rejected.length - 3} more` : ''}.`,
        );
      }
      if (!valid.length) return;

      setUploading({ count: valid.length, percent: 0 });
      try {
        await uploadFiles(valid, uploadFolderId, (percent) => setUploading((prev) => (prev ? { ...prev, percent } : prev)));
        toast.success(
          valid.length === 1 ? 'File uploaded' : `${valid.length} files uploaded`,
          uploadFolderId ? `Added to ${activeFolder?.name || 'this folder'}.` : 'Added to your library.',
        );
        await refreshWorkspace();
        setReloadKey((key) => key + 1);
      } catch (err) {
        toast.error('Upload failed', err instanceof ApiError ? err.message : 'Please try again.');
      } finally {
        setUploading(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [uploading, stats, toast, uploadFolderId, activeFolder, refreshWorkspace],
  );

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files || []);
    if (selected.length) void startUpload(selected);
  };

  // OS file drag & drop anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files');
    const onDragEnter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth += 1;
      setDragActive(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragActive(false);
      const dropped = Array.from(event.dataTransfer?.files || []);
      if (dropped.length) void startUpload(dropped);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [startUpload]);

  // -------------------------------------------------------------------------
  // Reordering cards
  // -------------------------------------------------------------------------
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    setActiveDragFile(files.find((file) => file.id === event.active.id) || null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragFile(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = files.findIndex((file) => file.id === active.id);
    const newIndex = files.findIndex((file) => file.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const previous = files;
    const next = arrayMove(files, oldIndex, newIndex);
    setFiles(next);
    reorderFiles(next.map((file) => file.id)).catch((err) => {
      setFiles(previous);
      toast.error('Could not save the new order', err instanceof ApiError ? err.message : 'Please try again.');
    });
  };

  // -------------------------------------------------------------------------
  // File actions
  // -------------------------------------------------------------------------
  const openFile = (file: StoredFile) => navigate(`/edit/${editorRoute(file.kind)}/${file.id}`);

  const handleDownload = async (file: StoredFile) => {
    try {
      await downloadFileById(file.id, file.name);
    } catch (err) {
      toast.error('Download failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const handleDownloadFolder = async (folder: FolderType) => {
    if (downloadingFolder) return;
    setDownloadingFolder(true);
    try {
      await downloadFolderArchive(folder.id, `${folder.name}.zip`);
      toast.success('Folder download ready', `${folder.name}.zip was saved to your downloads.`);
    } catch (err) {
      toast.error('Folder download failed', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setDownloadingFolder(false);
    }
  };

  const openRename = (file: StoredFile) => {
    setRenameTarget(file);
    setRenameValue(file.name);
    setRenameError('');
  };

  const submitRename = async () => {
    if (!renameTarget) return;
    const value = renameValue.trim();
    if (!value) {
      setRenameError('File name cannot be empty.');
      return;
    }
    setRenameBusy(true);
    setRenameError('');
    try {
      const updated = await renameFile(renameTarget.id, value);
      setFiles((prev) => prev.map((file) => (file.id === updated.id ? updated : file)));
      toast.success('File renamed', updated.name);
      setRenameTarget(null);
      void refreshWorkspace();
    } catch (err) {
      setRenameError(err instanceof ApiError ? err.message : 'Rename failed.');
    } finally {
      setRenameBusy(false);
    }
  };

  const openMove = (file: StoredFile) => {
    setMoveTarget(file);
    setMoveValue(file.folder ? String(file.folder) : 'root');
  };

  const submitMove = async () => {
    if (!moveTarget) return;
    const targetId = moveValue === 'root' ? null : Number(moveValue);
    setMoveBusy(true);
    try {
      const updated = await moveFile(moveTarget.id, targetId);
      const staysInView =
        isSearching ||
        folderParam === 'all' ||
        (folderParam === 'root' && targetId === null) ||
        (isNumericFolder && targetId === Number(folderParam));
      setFiles((prev) =>
        staysInView ? prev.map((file) => (file.id === updated.id ? updated : file)) : prev.filter((file) => file.id !== updated.id),
      );
      toast.success('File moved', targetId === null ? 'Moved to Unfiled.' : `Moved to ${updated.folder_name || 'folder'}.`);
      setMoveTarget(null);
      void refreshWorkspace();
    } catch (err) {
      toast.error('Could not move file', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setMoveBusy(false);
    }
  };

  const submitDeleteFile = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteFile(deleteTarget.id);
      setFiles((prev) => prev.filter((file) => file.id !== deleteTarget.id));
      toast.success('File deleted', deleteTarget.name);
      setDeleteTarget(null);
      void refreshWorkspace();
    } catch (err) {
      toast.error('Could not delete file', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const openCreateDoc = () => {
    setNewDocFormat('docx');
    setNewDocTemplate('blank');
    setNewDocName('Untitled document');
    setNewDocError('');
    setNewDocOpen(true);
  };

  const submitCreateDoc = async () => {
    if (newDocBusy) return;
    const rawName = newDocName.trim() || 'Untitled document';
    const template = DOC_TEMPLATES.find((item) => item.key === newDocTemplate) || DOC_TEMPLATES[0];
    setNewDocBusy(true);
    setNewDocError('');
    try {
      const created = await createDocument({
        name: rawName,
        format: newDocFormat,
        folder: uploadFolderId,
        ...(newDocFormat === 'docx'
          ? { html: template.html }
          : { text: newDocFormat === 'md' ? template.markdown : template.markdown.replace(/^#+\s*/gm, '') }),
      });
      setNewDocOpen(false);
      toast.success('Document created', `${created.name} is ready to edit.`);
      void refreshWorkspace();
      navigate(`/edit/${editorRoute(created.kind)}/${created.id}`);
    } catch (err) {
      setNewDocError(err instanceof ApiError ? err.message : 'Could not create the document.');
    } finally {
      setNewDocBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // Folder actions
  // -------------------------------------------------------------------------
  const openCreateFolder = () => {
    setFolderName('');
    setFolderError('');
    setFolderDialog({ mode: 'create' });
  };

  const openRenameFolder = (folder: FolderType) => {
    setFolderName(folder.name);
    setFolderError('');
    setFolderDialog({ mode: 'rename', folder });
  };

  const submitFolder = async () => {
    if (!folderDialog || folderDialog.mode === 'delete') return;
    const name = folderName.trim();
    if (!name) {
      setFolderError('Folder name cannot be empty.');
      return;
    }
    setFolderBusy(true);
    setFolderError('');
    try {
      if (folderDialog.mode === 'create') {
        const created = await createFolder(name);
        await Promise.all([refreshFolders(), refreshStats()]);
        toast.success('Folder created', created.name);
        setFolderDialog(null);
        setParams({ folder: String(created.id) });
      } else {
        const updated = await renameFolder(folderDialog.folder.id, name);
        await refreshFolders();
        toast.success('Folder renamed', updated.name);
        setFolderDialog(null);
      }
    } catch (err) {
      setFolderError(err instanceof ApiError ? err.message : 'Could not save the folder.');
    } finally {
      setFolderBusy(false);
    }
  };

  const submitDeleteFolder = async () => {
    if (!folderDialog || folderDialog.mode !== 'delete') return;
    const folder = folderDialog.folder;
    setFolderBusy(true);
    try {
      await deleteFolder(folder.id);
      await refreshWorkspace();
      toast.success('Folder deleted', `Files from “${folder.name}” moved to Unfiled.`);
      setFolderDialog(null);
      if (folderParam === String(folder.id)) setParams({ folder: null });
      else setReloadKey((key) => key + 1);
    } catch (err) {
      toast.error('Could not delete folder', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setFolderBusy(false);
    }
  };

  // -------------------------------------------------------------------------
  // Derived labels
  // -------------------------------------------------------------------------
  const heading = isSearching
    ? 'Search results'
    : folderParam === 'all'
      ? 'All files'
      : folderParam === 'root'
        ? 'Unfiled'
        : activeFolder?.name || 'Folder';

  const subtitle = loading && !files.length
    ? 'Opening your library…'
    : isSearching
      ? `${files.length} ${files.length === 1 ? 'match' : 'matches'} for “${debouncedSearch}” across all folders`
      : `${files.length} ${files.length === 1 ? 'file' : 'files'} · ${formatBytes(totalSize)}`;

  const skeleton = loading && files.length === 0;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-10 pt-6 sm:px-7 sm:pt-8 lg:px-10 lg:pt-10">
      {/* Visually hidden upload input — reused by the toolbar, empty state and ?upload=1.
          Kept in the accessibility tree (sr-only) so assistive tech can reach it too. */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        aria-label="Upload files from your device"
        tabIndex={-1}
        className="sr-only"
        onChange={onFileInputChange}
      />

      {/* Heading */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand">
            Workspace · {formatDateLong(new Date())}
          </p>
          <h1 className="mt-2 break-words font-display text-[2.35rem] font-semibold leading-[1.05] tracking-[-0.025em] text-ink sm:text-5xl">
            {heading}
          </h1>
          <p className="mt-2.5 text-sm text-muted">{subtitle}</p>
          {activeFolder && !isSearching && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleDownloadFolder(activeFolder)}
                disabled={downloadingFolder}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold text-brand transition-colors hover:bg-brand-soft disabled:opacity-50"
                title="Download every file in this folder as a ZIP archive"
              >
                <Download className="h-3.5 w-3.5" /> {downloadingFolder ? 'Zipping…' : 'Download folder'}
              </button>
              <button
                type="button"
                onClick={() => openRenameFolder(activeFolder)}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
              >
                <Pencil className="h-3.5 w-3.5" /> Rename folder
              </button>
              <button
                type="button"
                onClick={() => setFolderDialog({ mode: 'delete', folder: activeFolder })}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-bold text-muted transition-colors hover:bg-clay-soft hover:text-clay"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete folder
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Toolbar */}
      <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search files by name across all folders…"
            aria-label="Search files"
            className="field h-11 rounded-2xl bg-surface pl-10 pr-10 shadow-card focus:bg-surface"
          />
          {loading && search ? (
            <span className="absolute right-3.5 top-1/2 -translate-y-1/2">
              <Spinner className="h-4 w-4" />
            </span>
          ) : (
            search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-lg text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openCreateDoc}
            className="btn-secondary h-11 flex-1 rounded-2xl px-3.5 sm:flex-none"
            title="Create a new Word, Markdown or text document"
          >
            <FilePlus2 className="h-[17px] w-[17px] text-brand" />
            <span>New doc</span>
          </button>
          <button
            type="button"
            onClick={openCreateFolder}
            className="btn-secondary h-11 flex-1 rounded-2xl px-3.5 sm:flex-none"
            title="Create a folder"
          >
            <FolderPlus className="h-[17px] w-[17px]" />
            <span className="hidden xs:inline sm:inline">New folder</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="btn-primary h-11 flex-1 rounded-2xl px-4 sm:flex-none"
            disabled={Boolean(uploading)}
          >
            <UploadCloud className="h-[18px] w-[18px]" />
            {uploading ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      </div>

      {/* Mobile folder switcher */}
      <div className="no-scrollbar -mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1 lg:hidden">
        <FolderChip
          to="/"
          active={folderParam === 'all'}
          icon={<Folder className="h-3.5 w-3.5" />}
          label="All"
          count={stats?.total_files}
        />
        {folders.map((folder) => (
          <FolderChip
            key={folder.id}
            to={`/?folder=${folder.id}`}
            active={folderParam === String(folder.id)}
            icon={<Folder className="h-3.5 w-3.5" />}
            label={folder.name}
            count={folder.file_count}
          />
        ))}
        <FolderChip
          to="/?folder=root"
          active={folderParam === 'root'}
          icon={<Inbox className="h-3.5 w-3.5" />}
          label="Unfiled"
        />
        <button
          type="button"
          onClick={openCreateFolder}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-dashed border-line px-3.5 py-2 text-[13px] font-semibold text-muted hover:border-brand hover:text-brand"
        >
          <Plus className="h-3.5 w-3.5" /> New
        </button>
      </div>

      {/* Upload progress */}
      {uploading && (
        <div className="mt-5 animate-slide-up rounded-2xl border border-line bg-surface p-4 shadow-card">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-brand-soft text-brand">
              <CloudUpload className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ink">
                Uploading {uploading.count} {uploading.count === 1 ? 'file' : 'files'}…
              </p>
              <p className="text-xs text-muted">Keep this tab open — files are going straight to private storage.</p>
            </div>
            <span className="text-sm font-extrabold tabular-nums text-brand">{uploading.percent}%</span>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
            <div
              className="h-full rounded-full bg-brand transition-all duration-200"
              style={{ width: `${Math.max(4, uploading.percent)}%` }}
            />
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="mt-5 flex flex-col items-start gap-3 rounded-2xl border border-clay/30 bg-clay-soft/70 p-4 sm:flex-row sm:items-center">
          <AlertCircle className="h-5 w-5 shrink-0 text-clay" />
          <p className="min-w-0 flex-1 text-sm font-medium text-ink">{error}</p>
          <button type="button" className="btn-secondary h-9 px-3 py-1.5 text-xs" onClick={() => setReloadKey((key) => key + 1)}>
            <RefreshCw className="h-3.5 w-3.5" /> Try again
          </button>
        </div>
      )}

      {/* List */}
      <div className="mt-5">
        {skeleton ? (
          <div className="space-y-3">
            {[0, 1, 2].map((item) => (
              <div key={item} className="flex animate-pulse items-center gap-3 rounded-2xl border border-line bg-surface p-3.5">
                <div className="h-11 w-5 rounded-lg bg-line/70" />
                <div className="h-12 w-12 rounded-2xl bg-line/70" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-1/2 rounded-md bg-line/70" />
                  <div className="h-3 w-2/3 rounded-md bg-line/50" />
                </div>
              </div>
            ))}
          </div>
        ) : files.length === 0 && !error ? (
          isSearching ? (
            <EmptyState
              variant="search"
              title={`No matches for “${debouncedSearch}”`}
              description="Try a shorter name, check the spelling, or clear the search to browse your folders."
              action={
                <button type="button" className="btn-secondary" onClick={() => setSearch('')}>
                  <X className="h-4 w-4" /> Clear search
                </button>
              }
            />
          ) : (
            <EmptyState
              title={
                folderParam === 'all'
                  ? 'Your library is ready'
                  : folderParam === 'root'
                    ? 'Nothing unfiled'
                    : 'This folder is empty'
              }
              description={
                folderParam === 'all'
                  ? 'Drop documents, PDFs, images or text files anywhere on this page, or tap Upload. Click any card to open its editor.'
                  : 'Add files to this folder by uploading them here. You can also drag and drop them straight onto the page.'
              }
              action={
                <>
                  <button type="button" className="btn-primary" onClick={openCreateDoc}>
                    <FilePlus2 className="h-4 w-4" /> New document
                  </button>
                  <button type="button" className="btn-secondary" onClick={() => fileInputRef.current?.click()}>
                    <UploadCloud className="h-4 w-4" /> Upload files
                  </button>
                  {folderParam === 'all' && (
                    <button type="button" className="btn-secondary" onClick={openCreateFolder}>
                      <FolderPlus className="h-4 w-4" /> New folder
                    </button>
                  )}
                </>
              }
            />
          )
        ) : (
          <>
            {canReorder && (
              <div className="mb-2.5 flex items-center justify-between px-1 text-[11px] font-semibold text-faint">
                <span className="hidden items-center gap-1.5 sm:inline-flex">
                  <span className="grid h-4 w-4 place-items-center rounded border border-line text-[9px]">↕</span>
                  Drag the handle to reorder your stack
                </span>
                <span className="inline-flex items-center gap-1.5 sm:hidden">Hold the handle to drag & reorder</span>
                <span className="tabular-nums">{files.length} items</span>
              </div>
            )}
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragCancel={() => setActiveDragFile(null)}
            >
              <SortableContext items={files.map((file) => file.id)} strategy={verticalListSortingStrategy}>
                <div className={clsx('space-y-2.5 transition-opacity sm:space-y-3', loading && 'opacity-60')}>
                  {files.map((file) => (
                    <FileCard
                      key={file.id}
                      file={file}
                      canReorder={canReorder}
                      showFolder={showFolder}
                      onOpen={openFile}
                      onDownload={handleDownload}
                      onRename={openRename}
                      onMove={openMove}
                      onDelete={setDeleteTarget}
                    />
                  ))}
                </div>
              </SortableContext>
              <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.18, 0.67, 0.6, 1.22)' }}>
                {activeDragFile ? <FileCardPreview file={activeDragFile} /> : null}
              </DragOverlay>
            </DndContext>
          </>
        )}
      </div>

      {/* Full-page drop target */}
      {dragActive && (
        <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-canvas/80 p-4 backdrop-blur-sm sm:p-8">
          <div className="flex h-full w-full max-w-4xl flex-col items-center justify-center rounded-[2rem] border-2 border-dashed border-brand bg-surface/95 text-center shadow-pop">
            <div className="grid h-20 w-20 place-items-center rounded-3xl bg-brand text-brand-fg shadow-lift">
              <UploadCloud className="h-9 w-9" />
            </div>
            <h2 className="mt-6 font-display text-3xl font-semibold tracking-[-0.02em] text-ink sm:text-4xl">Drop to upload</h2>
            <p className="mt-2 max-w-sm px-5 text-sm text-muted">
              Documents, PDFs, images and text files go straight into{' '}
              <span className="font-bold text-ink">{activeFolder?.name || (folderParam === 'root' || folderParam === 'all' ? 'your library' : 'this folder')}</span>.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2 text-[11px] font-bold uppercase tracking-[0.08em] text-muted">
              {['DOCX', 'PDF', 'TXT / MD', 'PNG / JPG / WEBP'].map((type) => (
                <span key={type} className="rounded-full border border-line bg-raised px-2.5 py-1">
                  {type}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------- */}
      {/* Create / rename folder dialog                                    */}
      {/* ---------------------------------------------------------------- */}
      <Modal
        open={folderDialog?.mode === 'create' || folderDialog?.mode === 'rename'}
        onClose={() => setFolderDialog(null)}
        title={folderDialog?.mode === 'rename' ? 'Rename folder' : 'New folder'}
        description={
          folderDialog?.mode === 'rename'
            ? 'Give this folder a clearer name. Its files stay right where they are.'
            : 'Folders keep related files together. You can drag files between them any time.'
        }
        icon={<FolderPlus className="h-5 w-5" />}
        size="sm"
        dismissible={!folderBusy}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setFolderDialog(null)} disabled={folderBusy}>
              Cancel
            </button>
            <button type="button" className="btn-primary" onClick={submitFolder} disabled={folderBusy}>
              {folderBusy && <Spinner className="h-4 w-4 text-current" />}
              {folderDialog?.mode === 'rename' ? 'Save name' : 'Create folder'}
            </button>
          </>
        }
      >
        <label htmlFor="folder-name" className="label">
          Folder name
        </label>
        <input
          id="folder-name"
          value={folderName}
          onChange={(event) => {
            setFolderName(event.target.value);
            if (folderError) setFolderError('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitFolder();
          }}
          autoFocus
          maxLength={80}
          placeholder="e.g. Semester 5 — DBMS"
          className="field"
          aria-invalid={Boolean(folderError)}
        />
        {folderError && <p className="mt-2 text-[13px] font-medium text-clay">{folderError}</p>}
      </Modal>

      <ConfirmDialog
        open={folderDialog?.mode === 'delete'}
        title="Delete this folder?"
        description={
          folderDialog?.mode === 'delete'
            ? `“${folderDialog.folder.name}” will be removed. The ${folderDialog.folder.file_count} ${
                folderDialog.folder.file_count === 1 ? 'file' : 'files'
              } inside will be moved to Unfiled — nothing is deleted.`
            : ''
        }
        confirmLabel="Delete folder"
        busy={folderBusy}
        onConfirm={submitDeleteFolder}
        onClose={() => setFolderDialog(null)}
      />

      {/* ---------------------------------------------------------------- */}
      {/* Rename file dialog                                               */}
      {/* ---------------------------------------------------------------- */}
      <Modal
        open={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
        title="Rename file"
        description="Keep the file extension so the right editor still opens it."
        icon={<Pencil className="h-5 w-5" />}
        size="sm"
        dismissible={!renameBusy}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setRenameTarget(null)} disabled={renameBusy}>
              Cancel
            </button>
            <button type="button" className="btn-primary" onClick={submitRename} disabled={renameBusy}>
              {renameBusy && <Spinner className="h-4 w-4 text-current" />}
              Save name
            </button>
          </>
        }
      >
        <label htmlFor="rename-file" className="label">
          File name
        </label>
        <input
          id="rename-file"
          value={renameValue}
          onChange={(event) => {
            setRenameValue(event.target.value);
            if (renameError) setRenameError('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitRename();
          }}
          autoFocus
          maxLength={200}
          className="field"
          aria-invalid={Boolean(renameError)}
        />
        {renameError && <p className="mt-2 text-[13px] font-medium text-clay">{renameError}</p>}
      </Modal>

      {/* ---------------------------------------------------------------- */}
      {/* Move file dialog                                                 */}
      {/* ---------------------------------------------------------------- */}
      <Modal
        open={Boolean(moveTarget)}
        onClose={() => setMoveTarget(null)}
        title="Move to folder"
        description={moveTarget ? `Choose where “${moveTarget.name}” should live.` : undefined}
        icon={<FolderInput className="h-5 w-5" />}
        size="sm"
        dismissible={!moveBusy}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setMoveTarget(null)} disabled={moveBusy}>
              Cancel
            </button>
            <button type="button" className="btn-primary" onClick={submitMove} disabled={moveBusy}>
              {moveBusy && <Spinner className="h-4 w-4 text-current" />}
              Move file
            </button>
          </>
        }
      >
        <div className="space-y-1.5">
          {[{ id: 'root', name: 'Unfiled', count: undefined as number | undefined }, ...folders.map((folder) => ({ id: String(folder.id), name: folder.name, count: folder.file_count }))].map(
            (option) => {
              const selected = moveValue === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setMoveValue(option.id)}
                  className={clsx(
                    'flex w-full items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition-colors',
                    selected ? 'border-brand/60 bg-brand-soft/70' : 'border-line bg-surface hover:bg-raised',
                  )}
                >
                  {option.id === 'root' ? (
                    <Inbox className={clsx('h-[18px] w-[18px]', selected ? 'text-brand' : 'text-faint')} />
                  ) : (
                    <Folder className={clsx('h-[18px] w-[18px]', selected ? 'text-brand' : 'text-faint')} />
                  )}
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">{option.name}</span>
                  {typeof option.count === 'number' && (
                    <span className="text-xs font-semibold text-faint">{option.count}</span>
                  )}
                  <span
                    className={clsx(
                      'grid h-5 w-5 place-items-center rounded-full border-2',
                      selected ? 'border-brand bg-brand' : 'border-line bg-surface',
                    )}
                  >
                    {selected && <span className="h-1.5 w-1.5 rounded-full bg-brand-fg" />}
                  </span>
                </button>
              );
            },
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this file?"
        description={
          deleteTarget
            ? `“${deleteTarget.name}” (${formatBytes(deleteTarget.size)}) will be permanently removed from private storage. This cannot be undone.`
            : ''
        }
        confirmLabel="Delete file"
        busy={deleteBusy}
        onConfirm={submitDeleteFile}
        onClose={() => setDeleteTarget(null)}
      />

      {/* ---------------------------------------------------------------- */}
      {/* New document dialog                                              */}
      {/* ---------------------------------------------------------------- */}
      <Modal
        open={newDocOpen}
        onClose={() => !newDocBusy && setNewDocOpen(false)}
        title="Create a new document"
        description="Start from a blank page or a clean template and open it right in the editor."
        icon={<FileText className="h-5 w-5" />}
        size="lg"
        dismissible={!newDocBusy}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setNewDocOpen(false)} disabled={newDocBusy}>
              Cancel
            </button>
            <button type="button" className="btn-primary" onClick={() => void submitCreateDoc()} disabled={newDocBusy}>
              {newDocBusy ? <Spinner className="h-4 w-4 text-current" /> : <FilePlus2 className="h-4 w-4" />}
              {newDocBusy ? 'Creating…' : 'Create & open'}
            </button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
          <div>
            <label htmlFor="new-doc-name" className="label">
              Document name
            </label>
            <input
              id="new-doc-name"
              value={newDocName}
              onChange={(event) => {
                setNewDocName(event.target.value);
                if (newDocError) setNewDocError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitCreateDoc();
              }}
              autoFocus
              maxLength={140}
              className="field"
              placeholder="Untitled document"
            />
          </div>
          <div>
            <span className="label">Format</span>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'docx', label: '.docx' },
                  { id: 'md', label: '.md' },
                  { id: 'txt', label: '.txt' },
                ] as const
              ).map((fmt) => (
                <button
                  key={fmt.id}
                  type="button"
                  onClick={() => setNewDocFormat(fmt.id)}
                  className={clsx(
                    'h-[42px] rounded-xl border px-3 text-xs font-extrabold transition-colors',
                    newDocFormat === fmt.id
                      ? 'border-brand bg-brand-soft text-brand'
                      : 'border-line bg-surface text-muted hover:text-ink',
                  )}
                >
                  {fmt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-5">
          <span className="label">Starter template</span>
          <div className="grid gap-2 sm:grid-cols-2">
            {DOC_TEMPLATES.map((tpl) => {
              const selected = newDocTemplate === tpl.key;
              return (
                <button
                  key={tpl.key}
                  type="button"
                  onClick={() => {
                    const prevTpl = DOC_TEMPLATES.find((item) => item.key === newDocTemplate);
                    setNewDocTemplate(tpl.key);
                    if (!newDocName.trim() || newDocName === prevTpl?.defaultTitle) {
                      setNewDocName(tpl.defaultTitle);
                    }
                  }}
                  className={clsx(
                    'rounded-2xl border px-3.5 py-2.5 text-left transition-colors',
                    selected ? 'border-brand/60 bg-brand-soft/60' : 'border-line bg-surface hover:bg-raised',
                  )}
                >
                  <p className={clsx('text-sm font-bold', selected ? 'text-brand' : 'text-ink')}>{tpl.label}</p>
                  <p className="mt-0.5 text-xs text-muted">{tpl.description}</p>
                </button>
              );
            })}
          </div>
        </div>

        {newDocError && <p className="mt-3 text-[13px] font-medium text-clay">{newDocError}</p>}
      </Modal>
    </div>
  );
}
