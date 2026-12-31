import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import { PageLoader } from '../components/Spinner';
import { ApiError, fetchFileBlob, getFile } from '../lib/api';
import type { StoredFile } from '../lib/types';
import { PdfWorkspace } from './PdfWorkspace';

interface LoadedPdf {
  file: StoredFile;
  bytes: Uint8Array;
}

// ===========================================================================
// Route page: fetch PDF metadata + bytes, then hand them to the workspace
// ===========================================================================
export function PdfEditorPage() {
  const { id } = useParams();
  const fileId = Number(id);
  const [loaded, setLoaded] = useState<LoadedPdf | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!Number.isFinite(fileId)) {
      setError('That file id is not valid.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setLoaded(null);
    (async () => {
      try {
        const meta = await getFile(fileId);
        if (meta.kind !== 'pdf') {
          throw new Error('This file is not a PDF, so it cannot open in the PDF editor.');
        }
        const blob = await fetchFileBlob(meta.id);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (cancelled) return;
        if (bytes.byteLength === 0) throw new Error('This PDF is empty (0 bytes). Upload it again and retry.');
        setLoaded({ file: meta, bytes });
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Could not open this PDF.',
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileId, reloadKey]);

  if (loading) {
    return (
      <div className="min-h-dvh bg-canvas">
        <div className="sticky top-0 z-40 flex items-center gap-3 border-b border-line bg-surface/90 px-4 py-3 backdrop-blur-xl">
          <Link to="/" className="btn-ghost h-9 px-3 py-1.5 text-xs">
            ← Back to files
          </Link>
          <span className="text-sm font-bold text-ink">Opening PDF…</span>
        </div>
        <PageLoader label="Fetching pages from your private storage…" />
      </div>
    );
  }

  if (error || !loaded) {
    return (
      <div className="grid min-h-dvh place-items-center bg-canvas px-4">
        <div className="panel w-full max-w-md p-6 text-center sm:p-8">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-clay-soft text-clay">
            <AlertCircle className="h-7 w-7" />
          </div>
          <h1 className="mt-4 font-display text-2xl font-semibold text-ink">Could not open this PDF</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">{error || 'The file could not be loaded.'}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link to="/" className="btn-secondary">
              Back to files
            </Link>
            <button type="button" className="btn-primary" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PdfWorkspace
      key={`${loaded.file.id}-${reloadKey}`}
      initialFile={loaded.file}
      originalBytes={loaded.bytes}
      onReload={() => setReloadKey((key) => key + 1)}
    />
  );
}
