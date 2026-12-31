import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Combine,
  Download,
  ExternalLink,
  FileImage,
  Images,
  Minimize2,
  RotateCcw,
  ScanText,
  Sparkles,
} from 'lucide-react';
import { Modal } from './Modal';
import { FileSelectList } from './FileSelectList';
import { Spinner } from './Spinner';
import { useToast } from '../context/ToastContext';
import { useWorkspace } from '../context/WorkspaceContext';
import {
  ApiError,
  compressFile,
  downloadFileById,
  fetchBlobFromUrl,
  getFileLink,
  imagesToPdf,
  mergePdfs,
  triggerDownload,
  uploadGeneratedFile,
} from '../lib/api';
import type { CompressResult, StoredFile, ToolResult } from '../lib/types';
import { editorRoute, formatBytes, splitName } from '../lib/format';
import { loadPdfJsDocument, renderPageToCanvas } from '../lib/pdfjs';

export interface ToolModalProps {
  open: boolean;
  onClose: () => void;
  files: StoredFile[];
  onCreated: (file: StoredFile) => void;
}

function SuccessHeader({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col items-center pb-4 pt-1 text-center">
      <div className="grid h-14 w-14 place-items-center rounded-2xl bg-brand-soft text-brand">
        <CheckCircle2 className="h-7 w-7" strokeWidth={2} />
      </div>
      <h3 className="mt-3.5 font-display text-2xl font-semibold tracking-[-0.015em] text-ink">{title}</h3>
      <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted">{description}</p>
    </div>
  );
}

function ErrorNote({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="mt-3 rounded-xl bg-clay-soft px-3.5 py-2.5 text-[13px] font-medium leading-relaxed text-clay">
      {message}
    </p>
  );
}

function ResultFileCard({ file }: { file: StoredFile }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-line bg-raised/70 px-3.5 py-3">
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
        <Sparkles className="h-[18px] w-[18px]" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-ink">{file.name}</p>
        <p className="text-xs text-muted">
          {formatBytes(file.size)} · saved to {file.folder_name ? file.folder_name : 'your library'}
        </p>
      </div>
    </div>
  );
}

function useDownload() {
  const toast = useToast();
  return async (file: StoredFile) => {
    try {
      await downloadFileById(file.id, file.name);
    } catch (err) {
      toast.error('Download failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };
}

// ===========================================================================
// Compress to target size
// ===========================================================================
export function CompressModal({ open, onClose, files, onCreated }: ToolModalProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const download = useDownload();
  const { stats } = useWorkspace();
  const eligible = useMemo(() => files.filter((file) => file.kind === 'image' || file.kind === 'pdf'), [files]);

  const [fileId, setFileId] = useState<number | null>(null);
  const [amount, setAmount] = useState('150');
  const [unit, setUnit] = useState<'KB' | 'MB'>('KB');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CompressResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setFileId(null);
    setAmount('150');
    setUnit('KB');
    setBusy(false);
    setError('');
    setResult(null);
  }, [open]);

  const selected = eligible.find((file) => file.id === fileId) || null;
  const pdfNeedsGhostscript = selected?.kind === 'pdf' && stats && !stats.ghostscript_available;

  const chooseFile = (id: number) => {
    setFileId(id);
    setError('');
    const file = eligible.find((item) => item.id === id);
    if (!file) return;
    const suggested = Math.max(1024, file.size * 0.45);
    if (file.size >= 2 * 1024 * 1024) {
      setUnit('MB');
      setAmount((suggested / 1_048_576).toFixed(2));
    } else {
      setUnit('KB');
      setAmount(String(Math.max(1, Math.round(suggested / 1024))));
    }
  };

  const run = async () => {
    if (!selected) return;
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError('Enter a target size greater than zero.');
      return;
    }
    const targetBytes = Math.round(numeric * (unit === 'MB' ? 1_048_576 : 1024));
    if (targetBytes < 1024) {
      setError('Target size must be at least 1 KB.');
      return;
    }
    if (targetBytes >= selected.size) {
      setError(`Choose a size smaller than the original (${formatBytes(selected.size)}).`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await compressFile(selected.id, targetBytes);
      setResult(res);
      onCreated(res.file);
      toast.success('Compression finished', `${formatBytes(res.original_size)} → ${formatBytes(res.new_size)}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Compression failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const footer = result ? (
    <>
      <button type="button" className="btn-ghost" onClick={() => setResult(null)}>
        <RotateCcw className="h-4 w-4" /> Compress another
      </button>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          onClose();
          navigate(`/edit/${editorRoute(result.file.kind)}/${result.file.id}`);
        }}
      >
        <ExternalLink className="h-4 w-4" /> Open file
      </button>
      <button type="button" className="btn-primary" onClick={() => void download(result.file)}>
        <Download className="h-4 w-4" /> Download
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="button" className="btn-primary" onClick={run} disabled={busy || !selected || Boolean(pdfNeedsGhostscript)}>
        {busy ? <Spinner className="h-4 w-4 text-current" /> : <Minimize2 className="h-4 w-4" />}
        {busy ? 'Compressing…' : 'Compress file'}
      </button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compress to a target size"
      description="Shrink an image or PDF toward a size you choose. The original file is never touched — the result is saved as a new file."
      icon={<Minimize2 className="h-5 w-5" />}
      size="lg"
      dismissible={!busy}
      footer={footer}
    >
      {result ? (
        <>
          <SuccessHeader
            title={result.reached ? 'Target reached' : 'Best result ready'}
            description={
              result.reached
                ? 'Your compressed copy fits inside the target size and is saved in the same folder.'
                : 'This is the smallest result the compressor could produce. Try a slightly larger target if you need higher quality.'
            }
          />
          <div className="mb-4 grid grid-cols-3 gap-2 text-center">
            {[
              ['Original', formatBytes(result.original_size)],
              ['New size', formatBytes(result.new_size)],
              ['Target', formatBytes(result.target_bytes)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-2xl border border-line bg-raised/70 px-2 py-3">
                <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-faint">{label}</p>
                <p className="mt-1 text-sm font-extrabold text-ink sm:text-base">{value}</p>
              </div>
            ))}
          </div>
          {!result.reached && (
            <p className="mb-4 rounded-xl bg-gold-soft px-3.5 py-2.5 text-[13px] font-medium leading-relaxed text-gold">
              The target was very aggressive, so the compressor returned its smallest possible file
              ({formatBytes(result.new_size)}).
            </p>
          )}
          <ResultFileCard file={result.file} />
        </>
      ) : (
        <>
          <p className="label">1 · Choose an image or PDF</p>
          <FileSelectList
            files={eligible}
            selectedIds={fileId ? [fileId] : []}
            onToggle={chooseFile}
            multiple={false}
            emptyMessage="No images or PDFs in your library yet. Upload one from the Files page first."
            maxHeightClass="max-h-[13.5rem]"
          />

          <div className="mt-5 grid gap-3 sm:grid-cols-[1fr_auto]">
            <div>
              <label htmlFor="compress-target" className="label">
                2 · Target size
              </label>
              <div className="flex gap-2">
                <input
                  id="compress-target"
                  type="number"
                  min="0"
                  step="any"
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    if (error) setError('');
                  }}
                  className="field min-w-0 flex-1"
                  placeholder="e.g. 200"
                />
                <div className="flex rounded-xl border border-line bg-raised p-1">
                  {(['KB', 'MB'] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setUnit(option)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-extrabold transition-colors ${
                        unit === option ? 'bg-surface text-brand shadow-sm' : 'text-muted hover:text-ink'
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>
              {selected && (
                <p className="mt-2 text-xs text-muted">
                  Original: <span className="font-bold text-ink">{formatBytes(selected.size)}</span> — aim below that.
                  Images are re-encoded as JPEG; PDFs need Ghostscript on the server.
                </p>
              )}
            </div>
          </div>

          {pdfNeedsGhostscript && (
            <div className="mt-4 rounded-xl border border-gold/30 bg-gold-soft/70 px-3.5 py-3 text-[13px] leading-relaxed text-ink">
              <p className="font-bold">PDF compression needs Ghostscript</p>
              <p className="mt-0.5 text-muted">
                Install the free Ghostscript package and restart Django, or set <code className="rounded bg-ink/[0.06] px-1 py-0.5 font-mono text-xs">GHOSTSCRIPT_PATH</code> in{' '}
                <code className="rounded bg-ink/[0.06] px-1 py-0.5 font-mono text-xs">backend/.env</code>. Image compression works right now without it.
              </p>
            </div>
          )}

          <ErrorNote message={error} />
        </>
      )}
    </Modal>
  );
}

// ===========================================================================
// Images -> PDF
// ===========================================================================
export function ImagesToPdfModal({ open, onClose, files, onCreated }: ToolModalProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const download = useDownload();
  const eligible = useMemo(() => files.filter((file) => file.kind === 'image'), [files]);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [name, setName] = useState('Images.pdf');
  const [pageSize, setPageSize] = useState<'fit' | 'a4'>('fit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ToolResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedIds([]);
    setName('Images.pdf');
    setPageSize('fit');
    setBusy(false);
    setError('');
    setResult(null);
  }, [open]);

  const toggle = (id: number) => {
    setError('');
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const run = async () => {
    if (!selectedIds.length) {
      setError('Choose at least one image.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await imagesToPdf(selectedIds, name.trim() || 'Images.pdf', pageSize);
      setResult(res);
      onCreated(res.file);
      toast.success('PDF created', `${res.file.name} is in your library.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the PDF.');
    } finally {
      setBusy(false);
    }
  };

  const footer = result ? (
    <>
      <button type="button" className="btn-ghost" onClick={() => setResult(null)}>
        <RotateCcw className="h-4 w-4" /> Build another
      </button>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          onClose();
          navigate(`/edit/pdf/${result.file.id}`);
        }}
      >
        <ExternalLink className="h-4 w-4" /> Open PDF
      </button>
      <button type="button" className="btn-primary" onClick={() => void download(result.file)}>
        <Download className="h-4 w-4" /> Download
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="button" className="btn-primary" onClick={run} disabled={busy || selectedIds.length === 0}>
        {busy ? <Spinner className="h-4 w-4 text-current" /> : <Images className="h-4 w-4" />}
        {busy ? 'Building PDF…' : `Create PDF${selectedIds.length ? ` · ${selectedIds.length} ${selectedIds.length === 1 ? 'page' : 'pages'}` : ''}`}
      </button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Images to PDF"
      description="Pick images in the order you want them to appear. Each image becomes one page."
      icon={<Images className="h-5 w-5" />}
      size="lg"
      dismissible={!busy}
      footer={footer}
    >
      {result ? (
        <>
          <SuccessHeader title="Your PDF is ready" description="Every image became a page, and the new PDF is saved in your library." />
          <ResultFileCard file={result.file} />
        </>
      ) : (
        <>
          <p className="label">1 · Choose images in page order</p>
          <FileSelectList
            files={eligible}
            selectedIds={selectedIds}
            onToggle={toggle}
            multiple
            emptyMessage="No images in your library yet. Upload PNG, JPG or WebP files first."
          />

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="images-pdf-name" className="label">
                2 · PDF name
              </label>
              <input
                id="images-pdf-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={150}
                className="field"
                placeholder="Images.pdf"
              />
            </div>
            <div>
              <span className="label">3 · Page style</span>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['fit', 'Fit image', 'Page matches image'],
                    ['a4', 'A4 pages', 'Centred with margins'],
                  ] as const
                ).map(([value, title, hint]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setPageSize(value)}
                    className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                      pageSize === value ? 'border-brand bg-brand-soft/70' : 'border-line bg-surface hover:bg-raised'
                    }`}
                  >
                    <span className="block text-xs font-extrabold text-ink">{title}</span>
                    <span className="mt-0.5 block text-[11px] text-muted">{hint}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <ErrorNote message={error} />
        </>
      )}
    </Modal>
  );
}

// ===========================================================================
// Merge PDFs
// ===========================================================================
export function MergePdfsModal({ open, onClose, files, onCreated }: ToolModalProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const download = useDownload();
  const eligible = useMemo(() => files.filter((file) => file.kind === 'pdf'), [files]);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [name, setName] = useState('Merged.pdf');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ToolResult | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelectedIds([]);
    setName('Merged.pdf');
    setBusy(false);
    setError('');
    setResult(null);
  }, [open]);

  const toggle = (id: number) => {
    setError('');
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const run = async () => {
    if (selectedIds.length < 2) {
      setError('Choose at least two PDFs to merge.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await mergePdfs(selectedIds, name.trim() || 'Merged.pdf');
      setResult(res);
      onCreated(res.file);
      toast.success('PDFs merged', `${selectedIds.length} PDFs combined into ${res.file.name}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not merge the PDFs.');
    } finally {
      setBusy(false);
    }
  };

  const footer = result ? (
    <>
      <button type="button" className="btn-ghost" onClick={() => setResult(null)}>
        <RotateCcw className="h-4 w-4" /> Merge more
      </button>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          onClose();
          navigate(`/edit/pdf/${result.file.id}`);
        }}
      >
        <ExternalLink className="h-4 w-4" /> Open PDF
      </button>
      <button type="button" className="btn-primary" onClick={() => void download(result.file)}>
        <Download className="h-4 w-4" /> Download
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="button" className="btn-primary" onClick={run} disabled={busy || selectedIds.length < 2}>
        {busy ? <Spinner className="h-4 w-4 text-current" /> : <Combine className="h-4 w-4" />}
        {busy ? 'Merging…' : `Merge ${selectedIds.length || ''} PDFs`.trim()}
      </button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Merge PDFs"
      description="Select PDFs in the order you want them joined. Their pages are combined into one new PDF."
      icon={<Combine className="h-5 w-5" />}
      size="lg"
      dismissible={!busy}
      footer={footer}
    >
      {result ? (
        <>
          <SuccessHeader title="PDFs merged" description="The combined document is saved in your library. The original PDFs are unchanged." />
          <ResultFileCard file={result.file} />
        </>
      ) : (
        <>
          <p className="label">1 · Choose two or more PDFs in order</p>
          <FileSelectList
            files={eligible}
            selectedIds={selectedIds}
            onToggle={toggle}
            multiple
            emptyMessage="You need at least two PDFs in your library. Upload PDFs from the Files page first."
          />
          <div className="mt-5">
            <label htmlFor="merge-pdf-name" className="label">
              2 · Name for the merged PDF
            </label>
            <input
              id="merge-pdf-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={150}
              className="field"
              placeholder="Merged.pdf"
            />
          </div>
          <ErrorNote message={error} />
        </>
      )}
    </Modal>
  );
}

// ===========================================================================
// OCR
// ===========================================================================
function assetUrl(path: string): string {
  const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
  return new URL(`${base}${path.replace(/^\//, '')}`, window.location.origin).href;
}

const STATUS_LABELS: Record<string, string> = {
  'loading tesseract core': 'Loading OCR engine',
  'initializing tesseract': 'Starting OCR engine',
  'loading language traineddata': 'Loading English language data',
  'initializing api': 'Preparing recogniser',
  'recognizing text': 'Reading text',
};

export function OcrModal({ open, onClose, files, onCreated }: ToolModalProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const download = useDownload();
  const eligible = useMemo(() => files.filter((file) => file.kind === 'image' || file.kind === 'pdf'), [files]);

  const [fileId, setFileId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState({ status: 'Preparing…', percent: 0 });
  const [result, setResult] = useState<{ file: StoredFile; text: string; pages: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setFileId(null);
    setBusy(false);
    setError('');
    setProgress({ status: 'Preparing…', percent: 0 });
    setResult(null);
  }, [open]);

  const selected = eligible.find((file) => file.id === fileId) || null;

  const run = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    setProgress({ status: 'Fetching file', percent: 0 });
    let worker: Awaited<ReturnType<typeof import('tesseract.js').createWorker>> | null = null;
    try {
      const link = await getFileLink(selected.id, 'inline');
      const blob = await fetchBlobFromUrl(link.url);
      const { createWorker } = await import('tesseract.js');

      let pageTotal = 1;
      let pdfDoc: Awaited<ReturnType<typeof loadPdfJsDocument>> | null = null;
      if (selected.kind === 'pdf') {
        pdfDoc = await loadPdfJsDocument(await blob.arrayBuffer());
        pageTotal = pdfDoc.numPages;
      }

      setProgress({ status: 'Loading OCR engine', percent: 2 });
      worker = await createWorker('eng', 1, {
        workerPath: assetUrl('tesseract/worker.min.js'),
        corePath: assetUrl('tesseract').replace(/\/$/, ''),
        langPath: assetUrl('tessdata').replace(/\/$/, ''),
        logger: (message: { status?: string; progress?: number }) => {
          if (!message.status) return;
          const label = STATUS_LABELS[message.status] || message.status.replace(/^\w/, (char) => char.toUpperCase());
          setProgress((prev) => ({
            status: label,
            percent: Math.max(prev.percent, Math.round((message.progress || 0) * (prev.percent < 5 ? 5 : 10))),
          }));
        },
      });

      if (pdfDoc) {
        const pages: string[] = [];
        for (let pageNumber = 1; pageNumber <= pageTotal; pageNumber += 1) {
          const page = await pdfDoc.getPage(pageNumber);
          const canvas = await renderPageToCanvas(page, 2);
          setProgress({ status: `Reading page ${pageNumber} of ${pageTotal}`, percent: Math.round(((pageNumber - 1) / pageTotal) * 100) });
          const recognition = await worker.recognize(canvas);
          const text = (recognition.data.text || '').trim();
          if (text) pages.push(text);
          setProgress({ status: `Finished page ${pageNumber} of ${pageTotal}`, percent: Math.round((pageNumber / pageTotal) * 100) });
        }
        const combined = pages.join('\n\n');
        if (!combined) throw new Error('No readable text was found. Try a sharper scan or higher-contrast image.');
        await saveResult(combined, pageTotal);
      } else {
        setProgress({ status: 'Reading image', percent: 15 });
        const recognition = await worker.recognize(blob);
        const text = (recognition.data.text || '').trim();
        if (!text) throw new Error('No readable text was found. Try a sharper scan or higher-contrast image.');
        setProgress({ status: 'Saving text', percent: 95 });
        await saveResult(text, 1);
      }
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'OCR failed. Please try again.';
      setError(message);
    } finally {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          // Worker may already be gone.
        }
      }
      setBusy(false);
    }
  };

  async function saveResult(text: string, pages: number) {
    if (!selected) return;
    const { stem } = splitName(selected.name);
    const filename = `${stem} (OCR).txt`;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const created = await uploadGeneratedFile(blob, filename, selected.folder);
    onCreated(created);
    setResult({ file: created, text, pages });
    toast.success('Text recognised', `${created.name} was saved to your library.`);
  }

  const footer = result ? (
    <>
      <button type="button" className="btn-ghost" onClick={() => setResult(null)}>
        <RotateCcw className="h-4 w-4" /> Scan another
      </button>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          onClose();
          navigate(`/edit/doc/${result.file.id}`);
        }}
      >
        <ExternalLink className="h-4 w-4" /> Edit text
      </button>
      <button type="button" className="btn-primary" onClick={() => void download(result.file)}>
        <Download className="h-4 w-4" /> Download .txt
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="button" className="btn-primary" onClick={run} disabled={busy || !selected}>
        {busy ? <Spinner className="h-4 w-4 text-current" /> : <ScanText className="h-4 w-4" />}
        {busy ? 'Recognising…' : 'Extract text'}
      </button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="OCR a scan"
      description="Turn a photo or scanned PDF into selectable, editable text. Recognition runs right in your browser."
      icon={<ScanText className="h-5 w-5" />}
      size="lg"
      dismissible={!busy}
      footer={footer}
    >
      {result ? (
        <>
          <SuccessHeader
            title="Text extracted"
            description={`Found ${result.text.length.toLocaleString()} characters across ${result.pages} ${result.pages === 1 ? 'page' : 'pages'}. The text was saved as a .txt file.`}
          />
          <ResultFileCard file={result.file} />
          <div className="mt-4">
            <p className="label">Recognised text</p>
            <pre className="scrollbar-slim max-h-52 overflow-auto whitespace-pre-wrap rounded-2xl border border-line bg-raised/70 p-3.5 font-mono text-xs leading-relaxed text-ink">
              {result.text}
            </pre>
          </div>
        </>
      ) : (
        <>
          <p className="label">1 · Choose an image or scanned PDF</p>
          <FileSelectList
            files={eligible}
            selectedIds={fileId ? [fileId] : []}
            onToggle={(id) => {
              setFileId(id);
              setError('');
            }}
            multiple={false}
            emptyMessage="No images or PDFs in your library yet. Upload a scan or photo first."
            maxHeightClass="max-h-[13.5rem]"
          />

          {busy && (
            <div className="mt-5 rounded-2xl border border-line bg-raised/70 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="flex items-center gap-2 text-sm font-bold text-ink">
                  <Spinner className="h-4 w-4 text-brand" />
                  {progress.status}
                </p>
                <span className="text-xs font-extrabold tabular-nums text-brand">{progress.percent}%</span>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-brand transition-all duration-300" style={{ width: `${Math.max(4, progress.percent)}%` }} />
              </div>
              <p className="mt-2.5 text-xs leading-relaxed text-muted">
                The first run loads the offline OCR engine (about 25 MB), then later scans start much faster.
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 rounded-xl bg-clay-soft px-3.5 py-2.5 text-[13px] font-medium leading-relaxed text-clay">
              {error}
            </p>
          )}

          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-line bg-raised/50 px-3.5 py-3 text-xs leading-relaxed text-muted">
            <FileImage className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <p>
              English text is recognised. For best results use a straight, well-lit scan of at least 1000 px on the
              long side. Nothing is uploaded to a third-party OCR service.
            </p>
          </div>
        </>
      )}
    </Modal>
  );
}
