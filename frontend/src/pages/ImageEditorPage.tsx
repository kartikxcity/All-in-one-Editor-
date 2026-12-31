import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Canvas, FabricImage, IText, PencilBrush, Rect, type FabricObject } from 'fabric';
import {
  AlertCircle,
  Check,
  CircleDot,
  Crop,
  Download,
  Eraser,
  Maximize2,
  MousePointer2,
  Pencil,
  RotateCcw,
  RotateCw,
  Save,
  SquareDashedMousePointer,
  Trash2,
  Type,
} from 'lucide-react';
import { clsx } from 'clsx';
import { EditorHeader } from '../components/EditorHeader';
import { Modal } from '../components/Modal';
import { PageLoader, Spinner } from '../components/Spinner';
import { useToast } from '../context/ToastContext';
import { useWorkspace } from '../context/WorkspaceContext';
import {
  ApiError,
  downloadFileById,
  fetchFileBlob,
  getFile,
  saveBinaryContent,
  uploadGeneratedFile,
} from '../lib/api';
import type { StoredFile } from '../lib/types';
import { splitName } from '../lib/format';

type Tool = 'select' | 'draw' | 'text' | 'crop';
type ImageFormat = 'png' | 'jpeg' | 'webp';

const MAX_WORK_SIDE = 2400;
const MAX_WORK_PIXELS = 6_000_000;
const MIN_CROP = 24;
const MAX_RESIZE = 6000;

const SWATCHES = ['#111827', '#ffffff', '#ef4444', '#f59e0b', '#10b981', '#2563eb', '#8b5cf6', '#ec4899'];

function workingSize(naturalWidth: number, naturalHeight: number): { width: number; height: number } {
  const sideScale = MAX_WORK_SIDE / Math.max(naturalWidth, naturalHeight);
  const pixelScale = Math.sqrt(MAX_WORK_PIXELS / (naturalWidth * naturalHeight));
  const scale = Math.min(1, sideScale, pixelScale);
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

function outputFormatFor(extension: string): ImageFormat {
  if (extension === 'jpg' || extension === 'jpeg') return 'jpeg';
  if (extension === 'webp') return 'webp';
  return 'png';
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The image could not be decoded.'));
    image.src = src;
  });
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

// ===========================================================================
// Route page: load metadata + bytes, then hand off to the workspace
// ===========================================================================
export function ImageEditorPage() {
  const { id } = useParams();
  const fileId = Number(id);
  const [loaded, setLoaded] = useState<{ file: StoredFile; url: string; width: number; height: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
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
        if (meta.kind !== 'image') {
          throw new Error('This file is not an image, so it cannot open in the image editor.');
        }
        const blob = await fetchFileBlob(meta.id);
        objectUrl = URL.createObjectURL(blob);
        const probe = await loadHtmlImage(objectUrl);
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        setLoaded({
          file: meta,
          url: objectUrl,
          width: probe.naturalWidth || 1,
          height: probe.naturalHeight || 1,
        });
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Could not open this image.',
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fileId, reloadKey]);

  if (loading) {
    return (
      <div className="min-h-dvh bg-canvas">
        <div className="sticky top-0 z-40 flex items-center gap-3 border-b border-line bg-surface/90 px-4 py-3 backdrop-blur-xl">
          <Link to="/" className="btn-ghost h-9 px-3 py-1.5 text-xs">
            ← Back to files
          </Link>
          <span className="text-sm font-bold text-ink">Opening image…</span>
        </div>
        <PageLoader label="Loading your image…" />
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
          <h1 className="mt-4 font-display text-2xl font-semibold text-ink">Could not open this image</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">{error || 'The image could not be loaded.'}</p>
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
    <ImageWorkspace
      key={`${loaded.file.id}-${loaded.url}`}
      initialFile={loaded.file}
      objectUrl={loaded.url}
      naturalWidth={loaded.width}
      naturalHeight={loaded.height}
      onReload={() => setReloadKey((key) => key + 1)}
    />
  );
}

// ===========================================================================
// Workspace
// ===========================================================================
interface ImageWorkspaceProps {
  initialFile: StoredFile;
  objectUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  onReload: () => void;
}

function ImageWorkspace({ initialFile, objectUrl, naturalWidth, naturalHeight, onReload }: ImageWorkspaceProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const { refreshWorkspace } = useWorkspace();

  const initial = workingSize(naturalWidth, naturalHeight);

  const [file, setFile] = useState(initialFile);
  const [size, setSize] = useState(initial);
  const [cssSize, setCssSize] = useState({ width: 0, height: 0 });
  const [tool, setTool] = useState<Tool>('select');
  const [brushColor, setBrushColor] = useState('#ef4444');
  const [brushSize, setBrushSize] = useState(6);
  const [textColor, setTextColor] = useState('#111827');
  const [hasSelection, setHasSelection] = useState(false);
  const [cropInfo, setCropInfo] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'rotate' | 'crop' | 'resize' | 'reset'>(null);
  const [fatal, setFatal] = useState('');
  const [resizeOpen, setResizeOpen] = useState(false);
  const [resizeW, setResizeW] = useState(String(initial.width));
  const [resizeH, setResizeH] = useState(String(initial.height));
  const [resizeLock, setResizeLock] = useState(true);
  const [resizeError, setResizeError] = useState('');

  const hostWrapRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const fabricRef = useRef<Canvas | null>(null);
  const baseRef = useRef<FabricImage | null>(null);
  const cropRectRef = useRef<Rect | null>(null);
  const sizeRef = useRef(initial);
  const toolRef = useRef<Tool>('select');
  const readyRef = useRef(false);
  const convertingRef = useRef(false);
  const busyRef = useRef<typeof busy>(null);
  const fileRef = useRef(initialFile);
  const dirtyRef = useRef(false);
  const busyChange = (value: typeof busy) => {
    busyRef.current = value;
    setBusy(value);
  };
  const markDirty = (value = true) => {
    dirtyRef.current = value;
    setDirty(value);
  };

  const format = outputFormatFor(initialFile.extension);
  const scaledDown = initial.width !== naturalWidth || initial.height !== naturalHeight;

  // -------------------------------------------------------------------------
  // Fit the fabric wrapper to the viewport (CSS only; the backstore keeps
  // the working pixel dimensions so exports stay pixel-accurate).
  // -------------------------------------------------------------------------
  const fitToViewport = useCallback(() => {
    const wrap = hostWrapRef.current;
    const fabric = fabricRef.current;
    if (!wrap || !fabric) return;
    const { width: W, height: H } = sizeRef.current;
    const availableWidth = Math.max(200, wrap.clientWidth - 8);
    const availableHeight = Math.max(260, window.innerHeight * 0.66);
    const scale = Math.min(availableWidth / W, availableHeight / H, 1.25);
    const cssW = Math.max(1, Math.round(W * scale));
    const cssH = Math.max(1, Math.round(H * scale));
    fabric.setDimensions({ width: cssW, height: cssH }, { cssOnly: true });
    fabric.requestRenderAll();
    setCssSize((prev) => (prev.width === cssW && prev.height === cssH ? prev : { width: cssW, height: cssH }));
  }, []);

  // -------------------------------------------------------------------------
  // Fabric setup (runs once per mount)
  // -------------------------------------------------------------------------
  useEffect(() => {
    let disposed = false;
    const host = canvasHostRef.current;
    if (!host) return;
    host.innerHTML = '';
    const element = document.createElement('canvas');
    host.appendChild(element);

    const fabric = new Canvas(element, {
      width: sizeRef.current.width,
      height: sizeRef.current.height,
      enableRetinaScaling: false,
      preserveObjectStacking: true,
      selection: true,
      uniformScaling: true,
      backgroundColor: format === 'jpeg' ? '#ffffff' : undefined,
    });
    fabricRef.current = fabric;

    const readCropInfo = () => {
      const rect = cropRectRef.current;
      if (!rect) return;
      const { width: W, height: H } = sizeRef.current;
      const bounds = rect.getBoundingRect();
      const left = clamp(Math.round(bounds.left), 0, W - 1);
      const top = clamp(Math.round(bounds.top), 0, H - 1);
      const right = clamp(Math.round(bounds.left + bounds.width), left + 1, W);
      const bottom = clamp(Math.round(bounds.top + bounds.height), top + 1, H);
      setCropInfo({ left, top, width: right - left, height: bottom - top });
    };

    const onSelection = () => {
      const active = fabric.getActiveObject();
      setHasSelection(Boolean(active) && active !== cropRectRef.current);
    };
    const onModified = () => {
      if (convertingRef.current || !readyRef.current) return;
      if (fabric.getActiveObject() === cropRectRef.current) {
        readCropInfo();
        return;
      }
      markDirty(true);
    };
    const onPathCreated = () => {
      if (convertingRef.current || !readyRef.current) return;
      markDirty(true);
    };
    const onTextChanged = () => {
      if (convertingRef.current || !readyRef.current) return;
      markDirty(true);
    };
    const onTransform = () => {
      if (fabric.getActiveObject() === cropRectRef.current) readCropInfo();
    };

    fabric.on('selection:created', onSelection);
    fabric.on('selection:updated', onSelection);
    fabric.on('selection:cleared', onSelection);
    fabric.on('object:modified', onModified);
    fabric.on('path:created', onPathCreated);
    fabric.on('text:changed', onTextChanged);
    fabric.on('object:moving', onTransform);
    fabric.on('object:scaling', onTransform);

    (async () => {
      try {
        if (document.fonts?.ready) await document.fonts.ready;
        const image = await FabricImage.fromURL(objectUrl);
        if (disposed) return;
        const { width: W, height: H } = sizeRef.current;
        image.set({
          left: 0,
          top: 0,
          originX: 'left',
          originY: 'top',
          selectable: false,
          evented: false,
          hasControls: false,
          hasBorders: false,
          hoverCursor: 'default',
          lockMovementX: true,
          lockMovementY: true,
        });
        image.scaleX = W / (image.width || W);
        image.scaleY = H / (image.height || H);
        fabric.add(image);
        baseRef.current = image;
        readyRef.current = true;
        fitToViewport();
        fabric.requestRenderAll();
      } catch {
        if (!disposed) setFatal('The image could not be drawn on the editing canvas.');
      }
    })();

    return () => {
      disposed = true;
      readyRef.current = false;
      fabricRef.current = null;
      baseRef.current = null;
      cropRectRef.current = null;
      for (const name of [
        'selection:created',
        'selection:updated',
        'selection:cleared',
        'object:modified',
        'path:created',
        'text:changed',
        'object:moving',
        'object:scaling',
      ] as const) {
        fabric.off(name);
      }
      void fabric.dispose();
      host.innerHTML = '';
    };
    // The canvas is created once; objectUrl and format never change for a mounted workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the CSS size in sync with the working size and the viewport.
  useEffect(() => {
    sizeRef.current = size;
    fitToViewport();
  }, [size, fitToViewport]);

  useEffect(() => {
    const onResize = () => fitToViewport();
    window.addEventListener('resize', onResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && hostWrapRef.current?.parentElement) {
      observer = new ResizeObserver(() => fitToViewport());
      observer.observe(hostWrapRef.current.parentElement);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [fitToViewport]);

  // -------------------------------------------------------------------------
  // Base image helpers
  // -------------------------------------------------------------------------
  /** Replace the whole scene with a freshly rasterised base image. */
  const replaceBase = useCallback(
    async (source: string, width: number, height: number) => {
      const fabric = fabricRef.current;
      if (!fabric) return;
      const image = await FabricImage.fromURL(source);
      fabric.discardActiveObject();
      const existing = fabric.getObjects();
      if (existing.length) fabric.remove(...existing);
      cropRectRef.current = null;
      setCropInfo(null);
      sizeRef.current = { width, height };
      setSize({ width, height });
      fabric.setDimensions({ width, height });
      image.set({
        left: 0,
        top: 0,
        originX: 'left',
        originY: 'top',
        selectable: false,
        evented: false,
        hasControls: false,
        hasBorders: false,
        hoverCursor: 'default',
        lockMovementX: true,
        lockMovementY: true,
      });
      image.scaleX = width / (image.width || width);
      image.scaleY = height / (image.height || height);
      fabric.add(image);
      baseRef.current = image;
      setHasSelection(false);
      fitToViewport();
      fabric.requestRenderAll();
    },
    [fitToViewport],
  );

  /** Rasterise the current canvas to a PNG data URL at full working resolution. */
  const snapshot = useCallback((): string => {
    const fabric = fabricRef.current;
    if (!fabric) return '';
    const rect = cropRectRef.current;
    const rectWasVisible = rect?.visible ?? false;
    if (rect) rect.set('visible', false);
    const active = fabric.getActiveObject();
    if (active) {
      active.set('hoverCursor', 'default');
      fabric.discardActiveObject();
    }
    fabric.renderAll();
    const url = fabric.toDataURL({ format: 'png', multiplier: 1, enableRetinaScaling: false });
    if (rect) rect.set('visible', rectWasVisible);
    return url;
  }, []);

  // -------------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------------
  const removeCropRect = useCallback(() => {
    const fabric = fabricRef.current;
    const rect = cropRectRef.current;
    if (!fabric || !rect) return;
    fabric.remove(rect);
    cropRectRef.current = null;
    setCropInfo(null);
  }, []);

  const createCropRect = useCallback(() => {
    const fabric = fabricRef.current;
    if (!fabric || cropRectRef.current) return;
    const { width: W, height: H } = sizeRef.current;
    const rect = new Rect({
      left: Math.round(W * 0.08),
      top: Math.round(H * 0.08),
      width: Math.max(MIN_CROP, Math.round(W * 0.84)),
      height: Math.max(MIN_CROP, Math.round(H * 0.84)),
      fill: 'rgba(255,255,255,0.04)',
      stroke: '#2bb596',
      strokeWidth: Math.max(2, Math.round(Math.min(W, H) / 320)),
      strokeDashArray: [14, 9],
      strokeUniform: true,
      lockRotation: true,
      lockScalingFlip: true,
      transparentCorners: false,
      cornerColor: '#176b5b',
      cornerStrokeColor: '#ffffff',
      cornerStyle: 'circle',
      cornerSize: 16,
      borderColor: '#176b5b',
      padding: 0,
      objectCaching: false,
    });
    rect.setControlsVisibility({ mtr: false });
    fabric.add(rect);
    cropRectRef.current = rect;
    fabric.setActiveObject(rect);
    const bounds = rect.getBoundingRect();
    setCropInfo({
      left: Math.round(bounds.left),
      top: Math.round(bounds.top),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
    fabric.requestRenderAll();
  }, []);

  const selectTool = useCallback(
    (next: Tool) => {
      const fabric = fabricRef.current;
      if (!fabric || convertingRef.current) return;
      if (toolRef.current === 'crop' && next !== 'crop') removeCropRect();
      if (next === 'crop' && !baseRef.current) return;
      toolRef.current = next;
      setTool(next);
      fabric.isDrawingMode = next === 'draw';
      fabric.selection = next === 'select';
      fabric.skipTargetFind = next === 'draw';
      if (next === 'draw' && fabric.freeDrawingBrush) {
        fabric.freeDrawingBrush.color = brushColor;
        fabric.freeDrawingBrush.width = brushSize;
      }
      if (next === 'crop') {
        fabric.discardActiveObject();
        createCropRect();
      } else {
        fabric.discardActiveObject();
        setHasSelection(false);
      }
      fabric.requestRenderAll();
    },
    [brushColor, brushSize, createCropRect, removeCropRect],
  );

  // Live-update the brush when its settings change.
  useEffect(() => {
    const fabric = fabricRef.current;
    if (!fabric) return;
    const brush = fabric.freeDrawingBrush || new PencilBrush(fabric);
    brush.color = brushColor;
    brush.width = brushSize;
    fabric.freeDrawingBrush = brush;
  }, [brushColor, brushSize]);

  const addText = useCallback(() => {
    const fabric = fabricRef.current;
    if (!fabric || !baseRef.current) return;
    if (toolRef.current === 'crop') removeCropRect();
    toolRef.current = 'select';
    setTool('select');
    fabric.isDrawingMode = false;
    fabric.skipTargetFind = false;
    fabric.selection = true;

    const { width: W, height: H } = sizeRef.current;
    const fontSize = clamp(Math.round(Math.min(W, H) * 0.055), 22, 120);
    const text = new IText('Type here', {
      left: W / 2,
      top: H / 2,
      originX: 'center',
      originY: 'center',
      fill: textColor,
      fontSize,
      fontFamily: 'Manrope, Arial, sans-serif',
      fontWeight: 700,
      editable: true,
      padding: 4,
      transparentCorners: false,
      cornerColor: '#176b5b',
      cornerStrokeColor: '#ffffff',
      cornerStyle: 'circle',
      cornerSize: 13,
      borderColor: '#176b5b',
      borderScaleFactor: 1.6,
    });
    fabric.add(text);
    fabric.setActiveObject(text);
    setHasSelection(true);
    fabric.requestRenderAll();
    window.setTimeout(() => {
      if (fabricRef.current !== fabric) return;
      try {
        text.enterEditing();
        text.selectAll();
        fabric.requestRenderAll();
      } catch {
        // Editing can fail if the canvas is already gone; the text still exists.
      }
    }, 40);
  }, [removeCropRect, textColor]);

  const deleteSelected = useCallback(() => {
    const fabric = fabricRef.current;
    if (!fabric) return;
    const active = fabric.getActiveObject();
    if (!active || active === cropRectRef.current) return;
    if (active instanceof IText && active.isEditing) return;
    fabric.remove(active);
    fabric.discardActiveObject();
    setHasSelection(false);
    markDirty(true);
    fabric.requestRenderAll();
  }, []);

  // Keyboard shortcuts: Delete removes the selection, Ctrl/Cmd+S saves.
  const saveRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveRef.current();
        return;
      }
      if (typing) return;
      if ((event.key === 'Delete' || event.key === 'Backspace') && toolRef.current !== 'crop') {
        const active = fabricRef.current?.getActiveObject();
        if (active && !(active instanceof IText && active.isEditing)) {
          event.preventDefault();
          deleteSelected();
        }
      }
      if (event.key === 'Escape' && toolRef.current === 'crop') {
        selectTool('select');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected, selectTool]);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // -------------------------------------------------------------------------
  // Crop
  // -------------------------------------------------------------------------
  const applyCrop = async () => {
    const fabric = fabricRef.current;
    const rect = cropRectRef.current;
    if (!fabric || !rect || busyRef.current) return;
    busyChange('crop');
    try {
      const info = cropInfo || (() => {
        const bounds = rect.getBoundingRect();
        const W = sizeRef.current.width;
        const H = sizeRef.current.height;
        const left = clamp(Math.round(bounds.left), 0, W - 1);
        const top = clamp(Math.round(bounds.top), 0, H - 1);
        return {
          left,
          top,
          width: clamp(Math.round(bounds.width), 1, W - left),
          height: clamp(Math.round(bounds.height), 1, H - top),
        };
      })();
      const cropW = Math.max(1, info.width);
      const cropH = Math.max(1, info.height);
      if (cropW < MIN_CROP || cropH < MIN_CROP) {
        toast.error('Crop area is too small', `Make the crop box at least ${MIN_CROP} × ${MIN_CROP} pixels.`);
        return;
      }
      convertingRef.current = true;
      const full = snapshot();
      const source = await loadHtmlImage(full);
      const out = document.createElement('canvas');
      out.width = cropW;
      out.height = cropH;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('Canvas is unavailable in this browser.');
      ctx.drawImage(source, info.left, info.top, cropW, cropH, 0, 0, cropW, cropH);
      const cropped = out.toDataURL('image/png');
      await replaceBase(cropped, cropW, cropH);
      toolRef.current = 'select';
      setTool('select');
      fabric.isDrawingMode = false;
      fabric.selection = true;
      fabric.skipTargetFind = false;
      markDirty(true);
      toast.success('Image cropped', `Now ${cropW} × ${cropH} px.`);
    } catch (err) {
      toast.error('Crop failed', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      convertingRef.current = false;
      busyChange(null);
    }
  };

  // -------------------------------------------------------------------------
  // Rotate
  // -------------------------------------------------------------------------
  const rotate = async (direction: 1 | -1) => {
    const fabric = fabricRef.current;
    if (!fabric || busyRef.current || !baseRef.current) return;
    busyChange('rotate');
    try {
      convertingRef.current = true;
      if (toolRef.current === 'crop') {
        removeCropRect();
        toolRef.current = 'select';
        setTool('select');
        fabric.selection = true;
        fabric.skipTargetFind = false;
      }
      const full = snapshot();
      const source = await loadHtmlImage(full);
      const { width: W, height: H } = sizeRef.current;
      const nextW = H;
      const nextH = W;
      const out = document.createElement('canvas');
      out.width = nextW;
      out.height = nextH;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('Canvas is unavailable in this browser.');
      ctx.translate(nextW / 2, nextH / 2);
      ctx.rotate((direction * Math.PI) / 2);
      ctx.drawImage(source, -W / 2, -H / 2);
      await replaceBase(out.toDataURL('image/png'), nextW, nextH);
      markDirty(true);
    } catch (err) {
      toast.error('Could not rotate the image', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      convertingRef.current = false;
      busyChange(null);
    }
  };

  // -------------------------------------------------------------------------
  // Resize
  // -------------------------------------------------------------------------
  const openResize = () => {
    setResizeW(String(sizeRef.current.width));
    setResizeH(String(sizeRef.current.height));
    setResizeLock(true);
    setResizeError('');
    setResizeOpen(true);
  };

  const onResizeWidthChange = (value: string) => {
    setResizeW(value);
    setResizeError('');
    if (resizeLock) {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > 0) {
        const ratio = sizeRef.current.height / sizeRef.current.width;
        setResizeH(String(Math.max(1, Math.round(numeric * ratio))));
      }
    }
  };

  const onResizeHeightChange = (value: string) => {
    setResizeH(value);
    setResizeError('');
    if (resizeLock) {
      const numeric = Number(value);
      if (Number.isFinite(numeric) && numeric > 0) {
        const ratio = sizeRef.current.width / sizeRef.current.height;
        setResizeW(String(Math.max(1, Math.round(numeric * ratio))));
      }
    }
  };

  const applyResize = async () => {
    if (busyRef.current) return;
    const targetW = Math.round(Number(resizeW));
    const targetH = Math.round(Number(resizeH));
    if (!Number.isFinite(targetW) || !Number.isFinite(targetH) || targetW < 16 || targetH < 16) {
      setResizeError('Enter a width and height of at least 16 pixels.');
      return;
    }
    if (targetW > MAX_RESIZE || targetH > MAX_RESIZE) {
      setResizeError(`Keep each side at ${MAX_RESIZE.toLocaleString()} pixels or fewer.`);
      return;
    }
    const { width: currentW, height: currentH } = sizeRef.current;
    if (targetW === currentW && targetH === currentH) {
      setResizeOpen(false);
      return;
    }
    setResizeOpen(false);
    busyChange('resize');
    try {
      convertingRef.current = true;
      if (toolRef.current === 'crop') {
        removeCropRect();
        toolRef.current = 'select';
        setTool('select');
      }
      const full = snapshot();
      await replaceBase(full, targetW, targetH);
      markDirty(true);
      toast.success('Image resized', `Now ${targetW} × ${targetH} px.`);
    } catch (err) {
      toast.error('Resize failed', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      convertingRef.current = false;
      busyChange(null);
    }
  };

  // -------------------------------------------------------------------------
  // Reset / save / download
  // -------------------------------------------------------------------------
  const resetImage = () => {
    if (dirtyRef.current && !window.confirm('Discard all unsaved edits and reload the saved image?')) return;
    onReload();
  };

  const save = async () => {
    const fabric = fabricRef.current;
    if (!fabric || busyRef.current || !baseRef.current) return;
    busyChange('save');
    try {
      convertingRef.current = true;
      if (toolRef.current === 'crop') {
        removeCropRect();
        toolRef.current = 'select';
        setTool('select');
        fabric.selection = true;
        fabric.skipTargetFind = false;
      }
      fabric.discardActiveObject();
      fabric.isDrawingMode = false;
      fabric.renderAll();
      const blob = await fabric.toBlob({
        format,
        quality: 0.92,
        multiplier: 1,
        enableRetinaScaling: false,
      });
      if (!blob) throw new Error('The browser could not export the canvas.');
      if (fabric.isDrawingMode !== (toolRef.current === 'draw')) {
        fabric.isDrawingMode = toolRef.current === 'draw';
      }

      if (initialFile.extension === 'gif' || initialFile.extension === 'bmp') {
        // GIF/BMP cannot be written by a browser canvas, so save a PNG copy alongside the original.
        const { stem } = splitName(fileRef.current.name);
        const created = await uploadGeneratedFile(blob, `${stem}.png`, fileRef.current.folder);
        markDirty(false);
        await refreshWorkspace();
        toast.success('Saved as a new PNG', `${created.name} is in your library. The original file is untouched.`);
        navigate(`/edit/image/${created.id}`, { replace: true });
        return;
      }

      const updated = await saveBinaryContent(fileRef.current.id, blob, fileRef.current.name);
      fileRef.current = updated;
      setFile(updated);
      setHasSelection(false);
      markDirty(false);
      toast.success('Image saved', `${updated.name} was updated.`);
      void refreshWorkspace();
    } catch (err) {
      toast.error('Could not save the image', err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Please try again.');
    } finally {
      convertingRef.current = false;
      busyChange(null);
    }
  };
  saveRef.current = save;

  const handleDownload = async () => {
    try {
      await downloadFileById(file.id, file.name);
    } catch (err) {
      toast.error('Download failed', err instanceof ApiError ? err.message : 'Please try again.');
    }
  };

  const statusNode = fatal ? (
    <span className="inline-flex items-center gap-1 text-clay">
      <AlertCircle className="h-3.5 w-3.5" /> {fatal}
    </span>
  ) : busy === 'save' ? (
    <>
      <Spinner className="h-3.5 w-3.5" /> Saving…
    </>
  ) : busy ? (
    <>
      <Spinner className="h-3.5 w-3.5" /> Applying…
    </>
  ) : dirty ? (
    <>
      <CircleDot className="h-3.5 w-3.5 text-gold" /> Unsaved changes
    </>
  ) : (
    <>
      <Check className="h-3.5 w-3.5 text-brand" /> All changes saved
    </>
  );

  const actions = (
    <>
      <button
        type="button"
        className="btn-secondary h-9 gap-1.5 rounded-xl px-3 py-2 text-xs"
        onClick={() => void handleDownload()}
        title="Download the saved file"
      >
        <Download className="h-3.5 w-3.5" /> Download
      </button>
      <button
        type="button"
        className="btn-primary h-9 gap-1.5 rounded-xl px-3.5 py-2 text-xs"
        onClick={() => void save()}
        disabled={Boolean(busy) || Boolean(fatal) || !dirty}
        title="Save changes to this file (Ctrl+S)"
      >
        {busy === 'save' ? <Spinner className="h-3.5 w-3.5 text-brand-fg" /> : <Save className="h-3.5 w-3.5" />}
        {busy === 'save' ? 'Saving…' : 'Save'}
      </button>
    </>
  );

  const disabledAll = Boolean(busy) || Boolean(fatal);
  const displayW = size.width;
  const displayH = size.height;

  return (
    <div className="min-h-dvh bg-canvas">
      <EditorHeader file={file} status={statusNode} actions={actions} />

      <div className="mx-auto w-full max-w-6xl px-3 pb-10 pt-4 sm:px-6 sm:pt-6">
        {/* Primary tools */}
        <div className="scrollbar-slim flex items-center gap-1 overflow-x-auto rounded-2xl border border-line bg-surface p-1.5 shadow-card">
          <ToolButton label="Select & move" icon={<MousePointer2 className="h-[17px] w-[17px]" />} active={tool === 'select'} onClick={() => selectTool('select')} disabled={disabledAll} />
          <ToolButton label="Draw" icon={<Pencil className="h-[17px] w-[17px]" />} active={tool === 'draw'} onClick={() => selectTool('draw')} disabled={disabledAll} />
          <button
            type="button"
            onClick={addText}
            disabled={disabledAll}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[13px] font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:pointer-events-none disabled:opacity-40"
            title="Add a text box"
          >
            <Type className="h-[17px] w-[17px]" /> Add text
          </button>
          <ToolButton label="Crop" icon={<Crop className="h-[17px] w-[17px]" />} active={tool === 'crop'} onClick={() => selectTool('crop')} disabled={disabledAll} />

          <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />

          <ToolButton label="Rotate left" icon={<RotateCcw className="h-[17px] w-[17px]" />} onClick={() => void rotate(-1)} disabled={disabledAll} />
          <ToolButton label="Rotate right" icon={<RotateCw className="h-[17px] w-[17px]" />} onClick={() => void rotate(1)} disabled={disabledAll} />
          <button
            type="button"
            onClick={openResize}
            disabled={disabledAll}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[13px] font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:pointer-events-none disabled:opacity-40"
            title="Resize the image"
          >
            <Maximize2 className="h-[17px] w-[17px]" /> Resize
          </button>

          <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />

          <button
            type="button"
            onClick={deleteSelected}
            disabled={disabledAll || !hasSelection || tool === 'crop'}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[13px] font-bold text-muted transition-colors hover:bg-clay-soft hover:text-clay disabled:pointer-events-none disabled:opacity-35"
            title="Delete selected annotation (Delete)"
          >
            <Trash2 className="h-[17px] w-[17px]" /> Delete selected
          </button>
          <button
            type="button"
            onClick={resetImage}
            disabled={disabledAll || !dirty}
            className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[13px] font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:pointer-events-none disabled:opacity-35"
            title="Discard changes and reload the saved image"
          >
            <Eraser className="h-[17px] w-[17px]" /> Reset
          </button>
        </div>

        {/* Contextual options */}
        {tool === 'draw' && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-line bg-surface px-3.5 py-3 shadow-card">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-[0.1em] text-faint">Brush</span>
              <Swatches value={brushColor} onChange={setBrushColor} disabled={disabledAll} />
            </div>
            <label className="flex items-center gap-2.5 text-xs font-semibold text-muted">
              Size
              <input
                type="range"
                min={1}
                max={Math.max(24, Math.round(Math.min(displayW, displayH) / 12))}
                value={brushSize}
                onChange={(event) => setBrushSize(Number(event.target.value))}
                className="slider w-28 sm:w-36"
                aria-label="Brush size"
              />
              <span className="w-9 text-right text-xs font-extrabold tabular-nums text-ink">{brushSize}px</span>
            </label>
            <span className="hidden text-xs text-muted md:inline">Draw freehand on the image, then switch to Select to move or delete strokes.</span>
          </div>
        )}

        {tool === 'crop' && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-brand/30 bg-brand-soft/50 px-3.5 py-3">
            <div className="flex items-center gap-2 text-[13px] font-bold text-ink">
              <SquareDashedMousePointer className="h-[18px] w-[18px] text-brand" />
              Drag the box or its corners to choose the crop area.
            </div>
            {cropInfo && (
              <span className="rounded-lg bg-surface px-2.5 py-1 text-xs font-bold tabular-nums text-ink shadow-sm">
                {cropInfo.width} × {cropInfo.height} px · at {cropInfo.left}, {cropInfo.top}
              </span>
            )}
            <div className="ml-auto flex items-center gap-2">
              <button type="button" className="btn-secondary h-9 rounded-xl px-3.5 py-2 text-xs" onClick={() => selectTool('select')} disabled={Boolean(busy)}>
                Cancel
              </button>
              <button type="button" className="btn-primary h-9 rounded-xl px-3.5 py-2 text-xs" onClick={() => void applyCrop()} disabled={Boolean(busy)}>
                {busy === 'crop' ? <Spinner className="h-3.5 w-3.5 text-brand-fg" /> : <Crop className="h-3.5 w-3.5" />}
                Apply crop
              </button>
            </div>
          </div>
        )}

        {tool === 'select' && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 px-1 text-xs text-muted">
            <span>
              <span className="font-bold text-ink">Tip:</span> click any stroke or text to move, resize or delete it. Double-click text to edit it.
            </span>
            {hasSelection && (
              <div className="flex items-center gap-2">
                <span className="text-faint">Text & stroke colour:</span>
                <Swatches
                  value={textColor}
                  disabled={disabledAll}
                  onChange={(color) => {
                    setTextColor(color);
                    const fabric = fabricRef.current;
                    const active = fabric?.getActiveObject();
                    if (fabric && active && active !== cropRectRef.current) {
                      active.set('fill', color);
                      fabric.requestRenderAll();
                      markDirty(true);
                    }
                  }}
                />
              </div>
            )}
          </div>
        )}

        {tool === 'text' && (
          <div className="mt-2.5 flex items-center gap-2 text-xs text-muted">
            <Type className="h-4 w-4" /> Click “Add text” to drop a text box on the image.
          </div>
        )}

        {/* Stage */}
        <div ref={hostWrapRef} className="bg-checker mt-3 flex min-h-[300px] items-center justify-center overflow-hidden rounded-[1.5rem] border border-line p-3 shadow-card sm:p-5">
          {fatal ? (
            <div className="flex max-w-sm flex-col items-center gap-3 py-14 text-center">
              <AlertCircle className="h-8 w-8 text-clay" />
              <p className="text-sm font-semibold text-ink">{fatal}</p>
              <button type="button" className="btn-secondary" onClick={onReload}>
                Reload image
              </button>
            </div>
          ) : (
            <div
              ref={canvasHostRef}
              className="relative shrink-0 overflow-hidden rounded-lg shadow-pop ring-1 ring-black/10"
              style={{ width: cssSize.width || undefined, height: cssSize.height || undefined, minWidth: 1, minHeight: 1 }}
            />
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-[11.5px] text-muted">
          <p>
            Working size <span className="font-bold tabular-nums text-ink">{displayW} × {displayH} px</span>
            {scaledDown && (
              <span className="text-faint"> (original {naturalWidth} × {naturalHeight} px{format === 'jpeg' || format === 'webp' ? '' : ''})</span>
            )}
          </p>
          <p className="text-faint">
            {format === 'jpeg' ? 'Saves as JPEG · quality 92%' : format === 'webp' ? 'Saves as WebP · quality 92%' : 'Saves as PNG'}
            {(initialFile.extension === 'gif' || initialFile.extension === 'bmp') && ' copy (GIF/BMP cannot be written by a browser)'}
          </p>
        </div>
      </div>

      {/* Resize modal */}
      <Modal
        open={resizeOpen}
        onClose={() => setResizeOpen(false)}
        title="Resize image"
        description="Choose new pixel dimensions. Annotations you have added are applied into the resized image."
        icon={<Maximize2 className="h-5 w-5" />}
        size="sm"
        dismissible={!busy}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setResizeOpen(false)} disabled={Boolean(busy)}>
              Cancel
            </button>
            <button type="button" className="btn-primary" onClick={() => void applyResize()} disabled={Boolean(busy)}>
              {busy === 'resize' ? <Spinner className="h-4 w-4 text-current" /> : <Maximize2 className="h-4 w-4" />}
              Apply resize
            </button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="resize-w" className="label">
              Width (px)
            </label>
            <input
              id="resize-w"
              type="number"
              min={16}
              max={MAX_RESIZE}
              inputMode="numeric"
              value={resizeW}
              onChange={(event) => onResizeWidthChange(event.target.value)}
              className="field"
            />
          </div>
          <div>
            <label htmlFor="resize-h" className="label">
              Height (px)
            </label>
            <input
              id="resize-h"
              type="number"
              min={16}
              max={MAX_RESIZE}
              inputMode="numeric"
              value={resizeH}
              onChange={(event) => onResizeHeightChange(event.target.value)}
              className="field"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setResizeLock((value) => !value);
            setResizeError('');
          }}
          className="mt-3 flex items-center gap-2 text-[13px] font-semibold text-muted"
        >
          <span className={clsx('grid h-5 w-5 place-items-center rounded-md border-2 transition-colors', resizeLock ? 'border-brand bg-brand text-brand-fg' : 'border-line bg-surface')}>
            {resizeLock && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
          </span>
          Keep aspect ratio
        </button>
        <p className="mt-3 text-xs leading-relaxed text-muted">
          Current size: <span className="font-bold text-ink">{displayW} × {displayH} px</span>. Making an image much larger
          will not add detail. Maximum side: {MAX_RESIZE.toLocaleString()} px.
        </p>
        {resizeError && <p className="mt-3 rounded-xl bg-clay-soft px-3 py-2 text-[13px] font-medium text-clay">{resizeError}</p>}
      </Modal>
    </div>
  );
}

// ===========================================================================
// Small controls
// ===========================================================================
function ToolButton({
  label,
  icon,
  active,
  onClick,
  disabled,
}: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={label}
      aria-label={label}
      className={clsx(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-bold transition-colors disabled:pointer-events-none disabled:opacity-40',
        active ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-ink/[0.06] hover:text-ink',
      )}
    >
      {icon}
      <span className="hidden sm:inline">{label.split(' ')[0]}</span>
    </button>
  );
}

function Swatches({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (color: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      {SWATCHES.map((color) => {
        const active = value.toLowerCase() === color.toLowerCase();
        return (
          <button
            key={color}
            type="button"
            onClick={() => onChange(color)}
            disabled={disabled}
            aria-label={`Colour ${color}`}
            aria-pressed={active}
            className={clsx(
              'h-7 w-7 rounded-full border transition-transform hover:scale-110 disabled:pointer-events-none disabled:opacity-40',
              active ? 'scale-110 border-brand ring-2 ring-brand/30 ring-offset-2 ring-offset-surface' : 'border-black/15',
            )}
            style={{ backgroundColor: color }}
          />
        );
      })}
    </div>
  );
}
