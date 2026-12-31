import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Combine,
  Images,
  Lock,
  Minimize2,
  ScanText,
  ShieldCheck,
  UploadCloud,
  Wrench,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { useToast } from '../context/ToastContext';
import { ApiError, listFiles } from '../lib/api';
import type { StoredFile } from '../lib/types';
import { CompressModal, ImagesToPdfModal, MergePdfsModal, OcrModal } from '../components/ToolModals';
import { PageLoader } from '../components/Spinner';

type ToolKey = 'compress' | 'images' | 'merge' | 'ocr' | null;

const TOOL_CARDS: {
  key: Exclude<ToolKey, null>;
  title: string;
  description: string;
  icon: typeof Minimize2;
  tile: string;
  tags: string[];
  footnote?: string;
}[] = [
  {
    key: 'compress',
    title: 'Compress to a size',
    description: 'Shrink an image or PDF toward a target file size for uploads, portals and email.',
    icon: Minimize2,
    tile: 'bg-clay-soft text-clay',
    tags: ['Images', 'PDF'],
    footnote: 'PDF compression uses Ghostscript on the server.',
  },
  {
    key: 'images',
    title: 'Images to PDF',
    description: 'Turn a stack of photos or assignment scans into one tidy, ordered PDF.',
    icon: Images,
    tile: 'bg-brand-soft text-brand',
    tags: ['PNG', 'JPG', 'WebP', 'GIF'],
  },
  {
    key: 'merge',
    title: 'Merge PDFs',
    description: 'Combine several PDFs into a single document, in exactly the order you pick.',
    icon: Combine,
    tile: 'bg-[#e3ecfa] text-[#2d5ea8] dark:bg-[#172941] dark:text-[#8fb9f5]',
    tags: ['PDF', 'Up to 40 files'],
  },
  {
    key: 'ocr',
    title: 'OCR a scan',
    description: 'Pull selectable text out of a photo or scanned PDF and save it as a .txt file.',
    icon: ScanText,
    tile: 'bg-gold-soft text-gold',
    tags: ['Images', 'Scanned PDF', 'English'],
    footnote: 'Runs entirely in your browser — the scan never leaves your device for OCR.',
  },
];

export function ToolsPage() {
  const { stats, refreshWorkspace } = useWorkspace();
  const toast = useToast();
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [activeTool, setActiveTool] = useState<ToolKey>(null);

  const loadFiles = useCallback(async () => {
    try {
      setFiles(await listFiles());
      setLoadError('');
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Could not load your library.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const handleCreated = useCallback(
    (file: StoredFile) => {
      setFiles((prev) => [...prev.filter((item) => item.id !== file.id), file]);
      void refreshWorkspace();
    },
    [refreshWorkspace],
  );

  const shared = {
    files,
    onCreated: handleCreated,
    onClose: () => setActiveTool(null),
  };

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-10 pt-6 sm:px-7 sm:pt-8 lg:px-10 lg:pt-10">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand">Toolbox</p>
          <h1 className="mt-2 font-display text-[2.35rem] font-semibold leading-[1.05] tracking-[-0.025em] text-ink sm:text-5xl">
            Small tools, <em className="font-light italic">big shortcuts.</em>
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">
            One-off jobs for your documents and images. Every result is saved as a new file in your library, so
            originals always stay safe.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5 rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-xs font-semibold text-muted shadow-card">
          <Wrench className="h-4 w-4 text-brand" />
          {stats ? `${stats.total_files} files in library` : 'Loading library…'}
        </div>
      </div>

      <div className="mt-7 flex items-start gap-3 rounded-2xl border border-brand/20 bg-brand-soft/50 px-4 py-3.5">
        <ShieldCheck className="mt-0.5 h-[18px] w-[18px] shrink-0 text-brand" />
        <p className="text-[13px] leading-relaxed text-ink">
          <span className="font-bold">Private by default.</span>{' '}
          <span className="text-muted">
            Compression, PDF merging and image-to-PDF run on your own Django server. OCR runs locally in this browser
            tab. Nothing is sent to a third-party service.
          </span>
        </p>
      </div>

      {loadError && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-2xl border border-clay/30 bg-clay-soft/70 px-4 py-3 text-sm text-ink">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary h-9 px-3 py-1.5 text-xs" onClick={() => void loadFiles()}>
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <PageLoader label="Loading your tools…" />
      ) : (
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {TOOL_CARDS.map((tool) => {
            const Icon = tool.icon;
            const needsFiles = files.length === 0;
            return (
              <button
                key={tool.key}
                type="button"
                onClick={() => setActiveTool(tool.key)}
                disabled={needsFiles}
                className="group relative flex flex-col rounded-[1.65rem] border border-line bg-surface p-5 text-left shadow-card transition-all duration-200 hover:-translate-y-1 hover:border-ink/15 hover:shadow-lift active:translate-y-0 disabled:pointer-events-none disabled:opacity-55 sm:p-6"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className={`grid h-12 w-12 place-items-center rounded-2xl ${tool.tile}`}>
                    <Icon className="h-[22px] w-[22px]" strokeWidth={2} />
                  </span>
                  <span className="grid h-9 w-9 place-items-center rounded-full border border-line text-muted transition-all duration-200 group-hover:border-brand group-hover:bg-brand group-hover:text-brand-fg">
                    <ArrowUpRight className="h-4 w-4" />
                  </span>
                </div>
                <h2 className="mt-5 font-display text-[1.55rem] font-semibold leading-tight tracking-[-0.015em] text-ink">
                  {tool.title}
                </h2>
                <p className="mt-2 flex-1 text-[13.5px] leading-relaxed text-muted">{tool.description}</p>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {tool.tags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full border border-line bg-raised px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-[0.07em] text-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
                {tool.footnote && <p className="mt-3 text-[11.5px] leading-relaxed text-faint">{tool.footnote}</p>}
              </button>
            );
          })}
        </div>
      )}

      {!loading && files.length === 0 && (
        <div className="mt-5 flex flex-col items-center justify-between gap-3 rounded-2xl border border-dashed border-line px-5 py-4 text-center sm:flex-row sm:text-left">
          <p className="text-sm text-muted">
            Tools unlock as soon as you add a file.{' '}
            {stats?.ghostscript_available === false && 'PDF compression also needs Ghostscript on the server.'}
          </p>
          <Link to="/" className="btn-primary h-10 shrink-0 rounded-xl px-4 py-2 text-xs">
            <UploadCloud className="h-4 w-4" /> Upload a file
          </Link>
        </div>
      )}

      <div className="mt-8 flex items-start gap-2.5 text-xs leading-relaxed text-faint">
        <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <p>
          Outputs inherit the folder of the source file (or land in your library root). Large batches may take a few
          seconds — keep this tab open until the tool finishes.
        </p>
      </div>

      <CompressModal open={activeTool === 'compress'} {...shared} />
      <ImagesToPdfModal open={activeTool === 'images'} {...shared} />
      <MergePdfsModal open={activeTool === 'merge'} {...shared} />
      <OcrModal open={activeTool === 'ocr'} {...shared} />
    </div>
  );
}
