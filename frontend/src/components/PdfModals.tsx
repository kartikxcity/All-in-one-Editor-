import { useMemo, useState } from 'react';
import { Check, CheckCircle2, Copy, Download, ExternalLink, FileText, RotateCcw, Scissors, Stamp, Type } from 'lucide-react';
import { clsx } from 'clsx';
import { Modal } from './Modal';
import { Spinner } from './Spinner';
import { HIGHLIGHT_COLORS, STAMP_PRESETS, TEXT_COLORS } from '../lib/pdfWorkspaceUtils';
import { formatBytes } from '../lib/format';
import type { StoredFile } from '../lib/types';

// ===========================================================================
// Add / Edit text
// ===========================================================================
export interface TextAnnotationValue {
  text: string;
  fontSize: number;
  color: string;
  bold: boolean;
}

interface AddTextModalProps {
  defaultColor: string;
  initialValue?: TextAnnotationValue | null;
  onClose: () => void;
  onAdd: (value: TextAnnotationValue) => void;
}

export function AddTextModal({ defaultColor, initialValue, onClose, onAdd }: AddTextModalProps) {
  const editing = Boolean(initialValue);
  const [text, setText] = useState(initialValue?.text || '');
  const [fontSize, setFontSize] = useState(String(initialValue?.fontSize || 14));
  const [color, setColor] = useState(
    initialValue?.color || (TEXT_COLORS.includes(defaultColor) ? defaultColor : TEXT_COLORS[0]),
  );
  const [bold, setBold] = useState(Boolean(initialValue?.bold));
  const [error, setError] = useState('');

  const submit = () => {
    const value = text.replace(/\r\n?/g, '\n').trimEnd();
    if (!value.trim()) {
      setError('Type some text first.');
      return;
    }
    const size = Number(fontSize);
    if (!Number.isFinite(size) || size < 6 || size > 96) {
      setError('Font size must be between 6 and 96 points.');
      return;
    }
    onAdd({ text: value, fontSize: Math.round(size * 2) / 2, color, bold });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={editing ? 'Edit text annotation' : 'Add text to the page'}
      description={
        editing
          ? 'Update the wording, font size, colour or weight.'
          : 'The text is placed near the middle of the current page. Switch to Select afterwards to drag it where you want.'
      }
      icon={<Type className="h-5 w-5" />}
      size="md"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={submit}>
            <Type className="h-4 w-4" /> {editing ? 'Update text' : 'Place text'}
          </button>
        </>
      }
    >
      <label htmlFor="pdf-text" className="label">
        Text
      </label>
      <textarea
        id="pdf-text"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          if (error) setError('');
        }}
        rows={4}
        autoFocus
        maxLength={2000}
        placeholder="e.g. Approved — 29 Dec 2026"
        className="field resize-y leading-relaxed"
      />
      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
        Long lines wrap automatically. Built-in PDF fonts cover English and most Western-European characters; other
        scripts are saved as “?”.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-[9rem_1fr]">
        <div>
          <label htmlFor="pdf-text-size" className="label">
            Font size (pt)
          </label>
          <input
            id="pdf-text-size"
            type="number"
            min={6}
            max={96}
            step={0.5}
            inputMode="decimal"
            value={fontSize}
            onChange={(event) => {
              setFontSize(event.target.value);
              if (error) setError('');
            }}
            className="field"
          />
        </div>
        <div>
          <span className="label">Colour</span>
          <div className="flex flex-wrap items-center gap-2">
            {TEXT_COLORS.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setColor(option)}
                aria-label={`Text colour ${option}`}
                aria-pressed={color === option}
                className={clsx(
                  'h-8 w-8 rounded-full border transition-transform hover:scale-110',
                  color === option ? 'scale-110 border-brand ring-2 ring-brand/30 ring-offset-2 ring-offset-surface' : 'border-black/15',
                )}
                style={{ backgroundColor: option }}
              />
            ))}
            <button
              type="button"
              onClick={() => setBold((value) => !value)}
              aria-pressed={bold}
              className={clsx(
                'ml-1 inline-flex h-9 items-center rounded-xl border px-3 text-sm font-extrabold transition-colors',
                bold ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-muted hover:bg-raised',
              )}
              title="Bold"
            >
              B
            </button>
          </div>
        </div>
      </div>

      {error && <p className="mt-3 rounded-xl bg-clay-soft px-3 py-2 text-[13px] font-medium text-clay">{error}</p>}
    </Modal>
  );
}

// ===========================================================================
// Split PDF
// ===========================================================================
interface SplitPdfModalProps {
  pageCount: number;
  initialSelected: number[];
  defaultName: string;
  busy: boolean;
  error: string;
  result: StoredFile | null;
  onClose: () => void;
  onSubmit: (indices: number[], name: string) => void;
  onDownloadResult: () => void;
  onOpenResult: () => void;
  onSplitAnother: () => void;
}

export function SplitPdfModal({
  pageCount,
  initialSelected,
  defaultName,
  busy,
  error,
  result,
  onClose,
  onSubmit,
  onDownloadResult,
  onOpenResult,
  onSplitAnother,
}: SplitPdfModalProps) {
  const [selected, setSelected] = useState<number[]>(initialSelected);
  const [name, setName] = useState(defaultName);
  const [localError, setLocalError] = useState('');

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggle = (index: number) => {
    setLocalError('');
    setSelected((prev) => (prev.includes(index) ? prev.filter((item) => item !== index) : [...prev, index].sort((a, b) => a - b)));
  };

  const submit = () => {
    if (!selected.length) {
      setLocalError('Choose at least one page.');
      return;
    }
    const clean = name.trim() || defaultName;
    const base = clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
    onSubmit([...selected].sort((a, b) => a - b), base.slice(0, 150));
  };

  const footer = result ? (
    <>
      <button type="button" className="btn-ghost" onClick={onSplitAnother}>
        <RotateCcw className="h-4 w-4" /> Split again
      </button>
      <button type="button" className="btn-secondary" onClick={onOpenResult}>
        <ExternalLink className="h-4 w-4" /> Open PDF
      </button>
      <button type="button" className="btn-primary" onClick={onDownloadResult}>
        <Download className="h-4 w-4" /> Download
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="button" className="btn-primary" onClick={submit} disabled={busy}>
        {busy ? <Spinner className="h-4 w-4 text-current" /> : <Scissors className="h-4 w-4" />}
        {busy ? 'Building PDF…' : `Create PDF${selected.length ? ` · ${selected.length} ${selected.length === 1 ? 'page' : 'pages'}` : ''}`}
      </button>
    </>
  );

  return (
    <Modal
      open
      onClose={onClose}
      title={result ? 'Split PDF ready' : 'Split PDF'}
      description={
        result
          ? 'The new PDF contains the pages you picked, in the current order, with your rotations and annotations applied.'
          : 'Pick the pages to keep. The new PDF is saved as a separate file in the same folder — your current document stays untouched.'
      }
      icon={<Scissors className="h-5 w-5" />}
      size="lg"
      dismissible={!busy}
      footer={footer}
    >
      {result ? (
        <>
          <div className="flex flex-col items-center pb-4 pt-1 text-center">
            <div className="grid h-14 w-14 place-items-center rounded-2xl bg-brand-soft text-brand">
              <CheckCircle2 className="h-7 w-7" strokeWidth={2} />
            </div>
            <h3 className="mt-3.5 font-display text-2xl font-semibold tracking-[-0.015em] text-ink">Your pages are ready</h3>
            <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted">
              {selected.length} {selected.length === 1 ? 'page was' : 'pages were'} copied into a new PDF.
            </p>
          </div>
          <div className="flex items-center gap-3 rounded-2xl border border-line bg-raised/70 px-3.5 py-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
              <Scissors className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold text-ink">{result.name}</p>
              <p className="text-xs text-muted">
                {formatBytes(result.size)} · saved to {result.folder_name || 'your library'}
              </p>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="label mb-0">1 · Pages to include ({selected.length} of {pageCount})</p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelected(Array.from({ length: pageCount }, (_, index) => index))}
                className="rounded-lg px-2 py-1 text-xs font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={() => setSelected([])}
                className="rounded-lg px-2 py-1 text-xs font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
              >
                Clear
              </button>
            </div>
          </div>
          <div className="scrollbar-slim mt-2 grid max-h-[14.5rem] grid-cols-4 gap-2 overflow-y-auto pr-1 sm:grid-cols-6">
            {Array.from({ length: pageCount }, (_, index) => {
              const checked = selectedSet.has(index);
              return (
                <button
                  key={index}
                  type="button"
                  onClick={() => toggle(index)}
                  aria-pressed={checked}
                  className={clsx(
                    'flex h-11 items-center justify-center gap-1.5 rounded-xl border text-sm font-bold transition-colors',
                    checked ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-muted hover:border-ink/20 hover:text-ink',
                  )}
                >
                  <span
                    className={clsx(
                      'grid h-4 w-4 place-items-center rounded border-2',
                      checked ? 'border-brand bg-brand text-brand-fg' : 'border-line',
                    )}
                  >
                    {checked && <Check className="h-3 w-3" strokeWidth={3.5} />}
                  </span>
                  {index + 1}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11.5px] text-faint">Numbers follow the current page order (including rotations and any reordering).</p>

          <div className="mt-5">
            <label htmlFor="split-name" className="label">
              2 · Name for the new PDF
            </label>
            <input
              id="split-name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (localError) setLocalError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
              }}
              maxLength={140}
              className="field"
              placeholder={defaultName}
            />
          </div>

          {(localError || error) && (
            <p role="alert" className="mt-3 rounded-xl bg-clay-soft px-3.5 py-2.5 text-[13px] font-medium leading-relaxed text-clay">
              {localError || error}
            </p>
          )}
          <p className="mt-3 text-xs leading-relaxed text-muted">
            Annotations and highlights are flattened into the new PDF. The original file keeps its pages and stays in your
            library.
          </p>
        </>
      )}
    </Modal>
  );
}

export { HIGHLIGHT_COLORS };

// ===========================================================================
// Add Stamp
// ===========================================================================
export function AddStampModal({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (stamp: { text: string; color: string }) => void;
}) {
  const [label, setLabel] = useState('APPROVED');
  const [color, setColor] = useState(STAMP_PRESETS[0].color);

  const submit = () => {
    const clean = label.trim().toUpperCase().slice(0, 28);
    if (!clean) return;
    onAdd({ text: clean, color });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Place a stamp"
      description="Choose a preset stamp or type a custom label. Drag it anywhere on the page afterwards."
      icon={<Stamp className="h-5 w-5" />}
      size="md"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={submit} disabled={!label.trim()}>
            <Stamp className="h-4 w-4" /> Place stamp
          </button>
        </>
      }
    >
      <span className="label">Presets</span>
      <div className="flex flex-wrap gap-2">
        {STAMP_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => {
              setLabel(preset.label);
              setColor(preset.color);
            }}
            className={clsx(
              'rounded-xl border-2 px-3 py-1.5 text-xs font-black tracking-wider transition-transform hover:scale-105',
              label === preset.label ? 'ring-2 ring-brand/30' : '',
            )}
            style={{ borderColor: preset.color, color: preset.color, backgroundColor: `${preset.color}18` }}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_auto]">
        <div>
          <label htmlFor="pdf-stamp-label" className="label">
            Custom label
          </label>
          <input
            id="pdf-stamp-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={28}
            className="field font-bold uppercase tracking-wider"
          />
        </div>
        <div>
          <span className="label">Colour</span>
          <div className="flex h-[42px] items-center gap-1.5">
            {TEXT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                className={clsx(
                  'h-7 w-7 rounded-full border transition-transform hover:scale-110',
                  color === c ? 'scale-110 ring-2 ring-brand/40 ring-offset-2 ring-offset-surface' : 'border-black/15',
                )}
                style={{ backgroundColor: c }}
                aria-label={`Stamp colour ${c}`}
              />
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ===========================================================================
// Extract / Copy page text
// ===========================================================================
export function PageTextModal({
  pageNumber,
  text,
  onClose,
}: {
  pageNumber: number;
  text: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore clipboard failures */
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Text on page ${pageNumber}`}
      description="Extracted directly from this PDF page in your browser."
      icon={<FileText className="h-5 w-5" />}
      size="lg"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn-primary" onClick={() => void handleCopy()} disabled={!text.trim()}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy text'}
          </button>
        </>
      }
    >
      <textarea
        readOnly
        value={text || 'No selectable text was found on this page (it may be a scanned image).'}
        rows={12}
        className="field font-mono text-xs leading-relaxed"
      />
    </Modal>
  );
}
