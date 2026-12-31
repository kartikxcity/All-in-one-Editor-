import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Eraser, PenTool } from 'lucide-react';
import { Modal } from './Modal';

export interface SignatureResult {
  dataUrl: string;
  /** Pixel height / width of the trimmed signature. */
  aspect: number;
}

interface SignaturePadProps {
  open: boolean;
  onClose: () => void;
  onApply: (result: SignatureResult) => void;
}

const PAD_WIDTH = 720;
const PAD_HEIGHT = 260;
const INK = '#0f172a';

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function emptyBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

/**
 * A small signature pad. Strokes are drawn in dark ink on a transparent
 * canvas, so the trimmed PNG can be placed directly over a PDF page.
 */
export function SignaturePad({ open, onClose, onApply }: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  const boundsRef = useRef<Bounds>(emptyBounds());
  const [hasInk, setHasInk] = useState(false);

  const resetPad = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    boundsRef.current = emptyBounds();
    drawingRef.current = false;
    lastRef.current = null;
    setHasInk(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(resetPad, 20);
    return () => window.clearTimeout(timer);
  }, [open, resetPad]);

  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const expandBounds = (x: number, y: number) => {
    const bounds = boundsRef.current;
    bounds.minX = Math.min(bounds.minX, x);
    bounds.minY = Math.min(bounds.minY, y);
    bounds.maxX = Math.max(bounds.maxX, x);
    bounds.maxY = Math.max(bounds.maxY, y);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    const canvas = event.currentTarget;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const point = pointFromEvent(event);
    canvas.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    lastRef.current = point;
    expandBounds(point.x, point.y);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 1.9, 0, Math.PI * 2);
    ctx.fill();
    setHasInk(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const canvas = event.currentTarget;
    const ctx = canvas.getContext('2d');
    const last = lastRef.current;
    if (!ctx || !last) return;
    const point = pointFromEvent(event);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
    expandBounds(point.x, point.y);
    lastRef.current = point;
  };

  const endStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be released.
    }
  };

  const buildSignature = (): SignatureResult | null => {
    const canvas = canvasRef.current;
    const bounds = boundsRef.current;
    if (!canvas || bounds.minX === Infinity) return null;
    const padding = 14;
    const minX = Math.max(0, Math.floor(bounds.minX - padding));
    const minY = Math.max(0, Math.floor(bounds.minY - padding));
    const maxX = Math.min(canvas.width, Math.ceil(bounds.maxX + padding));
    const maxY = Math.min(canvas.height, Math.ceil(bounds.maxY + padding));
    const width = Math.max(8, maxX - minX);
    const height = Math.max(4, maxY - minY);

    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(canvas, minX, minY, width, height, 0, 0, width, height);
    return { dataUrl: out.toDataURL('image/png'), aspect: height / width };
  };

  const handleApply = () => {
    const result = buildSignature();
    if (!result) return;
    onApply(result);
    resetPad();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Draw your signature"
      description="Sign with a mouse, trackpad or finger. Your signature is placed on the current page and stays private."
      icon={<PenTool className="h-5 w-5" />}
      size="lg"
      footer={
        <>
          <button type="button" className="btn-ghost sm:mr-auto" onClick={resetPad} disabled={!hasInk}>
            <Eraser className="h-4 w-4" /> Clear
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={handleApply} disabled={!hasInk}>
            <PenTool className="h-4 w-4" /> Place signature
          </button>
        </>
      }
    >
      <div className="relative overflow-hidden rounded-2xl border-2 border-dashed border-line bg-[#fbfaf6]">
        <span className="pointer-events-none absolute left-4 top-3 text-[11px] font-bold uppercase tracking-[0.16em] text-[#a39c8c]">
          Sign here
        </span>
        <span className="pointer-events-none absolute inset-x-8 bottom-9 border-b border-[#d9d3c5]" aria-hidden="true" />
        <canvas
          ref={canvasRef}
          width={PAD_WIDTH}
          height={PAD_HEIGHT}
          className="block aspect-[720/260] w-full cursor-crosshair touch-none select-none"
          aria-label="Signature drawing area"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          onPointerLeave={(event) => {
            if (drawingRef.current) endStroke(event);
          }}
        />
        {!hasInk && (
          <p className="pointer-events-none absolute inset-0 grid place-items-center pt-6 text-sm font-medium text-[#b3ac9d]">
            Draw your signature above the line
          </p>
        )}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted">
        Only the strokes are kept — the background stays transparent. After placing it, drag the signature anywhere on
        the page. Signatures are flattened into the PDF when you press Save.
      </p>
    </Modal>
  );
}
