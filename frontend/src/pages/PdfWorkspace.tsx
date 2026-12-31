import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Combine,
  CopyPlus,
  Download,
  Eraser,
  FilePlus2,
  FileText,
  FileType2,
  GripVertical,
  Highlighter,
  ImagePlus,
  Minus,
  MousePointer2,
  Pencil,
  PenLine,
  PenTool,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Square,
  Stamp,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { clsx } from 'clsx';
import { EditorHeader } from '../components/EditorHeader';
import { PdfPageThumb } from '../components/PdfPageThumb';
import {
  AddStampModal,
  AddTextModal,
  PageTextModal,
  SplitPdfModal,
  type TextAnnotationValue,
} from '../components/PdfModals';
import { SignaturePad, type SignatureResult } from '../components/SignaturePad';
import { PageLoader, Spinner } from '../components/Spinner';
import { useToast } from '../context/ToastContext';
import { useWorkspace } from '../context/WorkspaceContext';
import {
  ApiError,
  convertPdfToDocx,
  downloadFileById,
  saveBinaryContent,
  uploadGeneratedFile,
} from '../lib/api';
import { loadPdfJsDocument, type PdfJsDocument } from '../lib/pdfjs';
import {
  clamp01,
  clampPdfRect,
  displayDimensions,
  displayPointToPdfFractions,
  displayRectToPdfRect,
  normalizeRotation,
  pdfRectToDisplay,
  pdfToDisplay,
  type DisplayRect,
} from '../lib/pdfGeometry';
import { buildPdfFromPages } from '../lib/pdfExport';
import {
  absRotation,
  HIGHLIGHT_COLORS,
  INK_COLORS,
  moveAnnotation,
  pdfVectorToDisplay,
  TEXT_COLORS,
  toExportPage,
  type PageState,
  type TextTool,
} from '../lib/pdfWorkspaceUtils';
import type { PdfAnnotation, StoredFile } from '../lib/types';
import { splitName, uid } from '../lib/format';

const MAX_PAGES_PER_SPLIT = 400;
const STROKE_WIDTHS = [
  { label: 'Fine', value: 1.8 },
  { label: 'Medium', value: 3.2 },
  { label: 'Bold', value: 5.5 },
];
const ZOOM_STEPS = [0.6, 0.75, 1, 1.25, 1.5, 2];

function readImageNormalized(file: File): Promise<{ dataUrl: string; aspect: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onload = () => {
      const src = String(reader.result || '');
      const img = new window.Image();
      img.onload = () => {
        if (!img.naturalWidth || !img.naturalHeight) {
          reject(new Error('The image has no usable dimensions.'));
          return;
        }
        const maxSide = 1600;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not process image.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const isJpeg = /image\/jpe?g/i.test(file.type);
        const dataUrl = canvas.toDataURL(isJpeg ? 'image/jpeg' : 'image/png', 0.92);
        resolve({ dataUrl, aspect: h / w });
      };
      img.onerror = () => reject(new Error('That file could not be decoded as an image.'));
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

function friendlyPdfError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name || '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'PasswordException') {
    return 'This PDF is password-protected. Remove the password with another tool, upload it again and then edit it here.';
  }
  if (name === 'InvalidPDFException') {
    return 'This file does not look like a valid PDF. It may be damaged or only partly uploaded.';
  }
  return message || 'Could not open this PDF.';
}

interface PdfWorkspaceProps {
  initialFile: StoredFile;
  originalBytes: Uint8Array;
  onReload: () => void;
}

export function PdfWorkspace({ initialFile, originalBytes, onReload }: PdfWorkspaceProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const { refreshWorkspace } = useWorkspace();

  const [file, setFile] = useState(initialFile);
  const [pdfDoc, setPdfDoc] = useState<PdfJsDocument | null>(null);
  const [pages, setPages] = useState<PageState[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const [tool, setTool] = useState<TextTool>('select');
  const [highlightColor, setHighlightColor] = useState(HIGHLIGHT_COLORS[0]);
  const [inkColor, setInkColor] = useState(INK_COLORS[0]);
  const [strokeWidth, setStrokeWidth] = useState(STROKE_WIDTHS[1].value);
  const [textColor, setTextColor] = useState(TEXT_COLORS[0]);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'convert'>(null);
  const [zoomMode, setZoomMode] = useState<'fit' | number>('fit');
  const [displayCss, setDisplayCss] = useState({ width: 0, height: 0, scale: 1 });
  const [containerWidth, setContainerWidth] = useState(0);
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState('');
  const [renderNonce, setRenderNonce] = useState(0);
  const [draftRect, setDraftRect] = useState<DisplayRect | null>(null);
  const [draftInk, setDraftInk] = useState<Array<{ u: number; v: number }> | null>(null);
  const [draftLine, setDraftLine] = useState<{ u1: number; v1: number; u2: number; v2: number } | null>(null);
  const [textOpen, setTextOpen] = useState(false);
  const [editingTextAnn, setEditingTextAnn] = useState<PdfAnnotation | null>(null);
  const [stampOpen, setStampOpen] = useState(false);
  const [pageTextModal, setPageTextModal] = useState<{ pageNumber: number; text: string } | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitBusy, setSplitBusy] = useState(false);
  const [splitError, setSplitError] = useState('');
  const [splitResult, setSplitResult] = useState<StoredFile | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);

  // -------------------------------------------------------------------------
  // Refs kept in sync for event handlers / async saves
  // -------------------------------------------------------------------------
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const pdfImageInputRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  const pagesRef = useRef<PageState[]>([]);
  const fileRef = useRef(initialFile);
  const busyRef = useRef<null | 'save' | 'convert'>(null);
  const selectedAnnIdRef = useRef<string | null>(null);
  const displayCssRef = useRef(displayCss);
  const saveRef = useRef<() => Promise<void>>(async () => {});
  const undoStackRef = useRef<PageState[][]>([]);
  const redoStackRef = useRef<PageState[][]>([]);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    original: PdfAnnotation;
    moved: boolean;
  } | null>(null);
  const rectDraftRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);
  const inkDraftRef = useRef<{
    pointerId: number;
    points: Array<{ u: number; v: number }>;
  } | null>(null);
  const lineDraftRef = useRef<{
    pointerId: number;
    u1: number;
    v1: number;
  } | null>(null);

  pagesRef.current = pages;
  fileRef.current = file;
  selectedAnnIdRef.current = selectedAnnId;
  displayCssRef.current = displayCss;

  const currentIndex = useMemo(() => pages.findIndex((page) => page.id === currentId), [pages, currentId]);
  const current = currentIndex >= 0 ? pages[currentIndex] : null;
  const currentRef = useRef<PageState | null>(null);
  currentRef.current = current;

  const selectedAnnotation = current && selectedAnnId ? current.annotations.find((item) => item.id === selectedAnnId) || null : null;
  const ready = Boolean(pdfDoc) && Boolean(current) && !loadError;
  const splitDefaultName = useMemo(() => `${splitName(file.name).stem} (split).pdf`, [file.name]);

  const markDirty = useCallback((value = true) => {
    dirtyRef.current = value;
    setDirty(value);
  }, []);

  const pushHistory = useCallback(() => {
    undoStackRef.current.push(pagesRef.current);
    if (undoStackRef.current.length > 50) undoStackRef.current.shift();
    redoStackRef.current = [];
    setUndoCount(undoStackRef.current.length);
    setRedoCount(0);
  }, []);

  const undo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(pagesRef.current);
    setPages(prev);
    if (prev.length && !prev.some((p) => p.id === currentId)) {
      setCurrentId(prev[0].id);
    }
    setSelectedAnnId(null);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
    markDirty(true);
  }, [currentId, markDirty]);

  const redo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(pagesRef.current);
    setPages(next);
    if (next.length && !next.some((p) => p.id === currentId)) {
      setCurrentId(next[0].id);
    }
    setSelectedAnnId(null);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
    markDirty(true);
  }, [currentId, markDirty]);

  // -------------------------------------------------------------------------
  // Load the PDF with PDF.js and describe every page
  // -------------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PdfJsDocument | null = null;
    (async () => {
      try {
        const doc = await loadPdfJsDocument(originalBytes);
        loadedDoc = doc;
        if (cancelled) {
          void doc.loadingTask.destroy();
          return;
        }
        const list: PageState[] = [];
        for (let index = 0; index < doc.numPages; index += 1) {
          const page = await doc.getPage(index + 1);
          if (cancelled) return;
          const unrotated = page.getViewport({ scale: 1, rotation: 0 });
          list.push({
            id: uid('pg'),
            sourceIndex: index,
            baseRotation: normalizeRotation(page.rotate),
            delta: 0,
            wPt: unrotated.width,
            hPt: unrotated.height,
            annotations: [],
          });
        }
        if (cancelled) return;
        setPdfDoc(doc);
        setPages(list);
        setCurrentId(list[0]?.id || null);
      } catch (error) {
        if (!cancelled) setLoadError(friendlyPdfError(error));
      }
    })();
    return () => {
      cancelled = true;
      if (loadedDoc) void loadedDoc.loadingTask.destroy();
    };
  }, [originalBytes]);

  // Measure the stage so pages fit the available width.
  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const update = () => setContainerWidth(Math.floor(element.clientWidth));
    update();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update);
      observer.observe(element);
    }
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  // Render the current page onto the canvas whenever page / rotation / width / zoom changes.
  useEffect(() => {
    if (!pdfDoc || !current || containerWidth <= 0) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    const sourceIndex = current.sourceIndex;
    const rotation = absRotation(current);

    if (sourceIndex < 0) {
      const dims = displayDimensions(current.wPt, current.hPt, rotation);
      const availableWidth = Math.max(180, containerWidth - 2);
      const availableHeight = Math.max(240, window.innerHeight * 0.66);
      const fitScale = Math.min(availableWidth / dims.width, availableHeight / dims.height, 1.75);
      const cssScale = zoomMode === 'fit' ? fitScale : zoomMode;
      const cssWidth = Math.max(1, Math.round(dims.width * cssScale));
      const cssHeight = Math.max(1, Math.round(dims.height * cssScale));
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = Math.max(1, cssWidth);
        canvas.height = Math.max(1, cssHeight);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }
      setDisplayCss({ width: cssWidth, height: cssHeight, scale: cssWidth / dims.width });
      setRendering(false);
      setRenderError('');
      return;
    }

    setRendering(true);
    setRenderError('');
    (async () => {
      try {
        const page = await pdfDoc.getPage(sourceIndex + 1);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1, rotation });
        const availableWidth = Math.max(180, containerWidth - 2);
        const availableHeight = Math.max(240, window.innerHeight * 0.66);
        const fitScale = Math.min(availableWidth / base.width, availableHeight / base.height, 1.75);
        const cssScale = zoomMode === 'fit' ? fitScale : zoomMode;
        const cssWidth = Math.max(1, Math.round(base.width * cssScale));
        const cssHeight = Math.max(1, Math.round(base.height * cssScale));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const renderScale = Math.min(cssScale * dpr, 2800 / Math.max(base.width, base.height));
        const viewport = page.getViewport({ scale: renderScale, rotation });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        setDisplayCss({ width: cssWidth, height: cssHeight, scale: cssWidth / base.width });
        task = page.render({ canvas, viewport });
        await task.promise;
        if (!cancelled) setRendering(false);
      } catch (error) {
        if (cancelled) return;
        const name = (error as { name?: string } | null)?.name;
        if (name === 'RenderingCancelledException' || name === 'AbortException') return;
        setRendering(false);
        setRenderError(error instanceof Error ? error.message : 'This page could not be rendered.');
      }
    })();
    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // The render already finished.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDoc, current?.id, current?.sourceIndex, current?.baseRotation, current?.delta, containerWidth, renderNonce, zoomMode]);

  // Warn before closing the tab with unsaved edits.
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
  // Page navigation & editing helpers
  // -------------------------------------------------------------------------
  const selectPage = (id: string) => {
    if (id === currentId) return;
    setCurrentId(id);
    setSelectedAnnId(null);
    setDraftRect(null);
    setDraftInk(null);
    setDraftLine(null);
    dragRef.current = null;
    rectDraftRef.current = null;
    inkDraftRef.current = null;
    lineDraftRef.current = null;
  };

  const goRelative = (offset: number) => {
    const target = pages[currentIndex + offset];
    if (target) selectPage(target.id);
  };

  const changeTool = (next: TextTool) => {
    setTool(next);
    setDraftRect(null);
    setDraftInk(null);
    setDraftLine(null);
    rectDraftRef.current = null;
    inkDraftRef.current = null;
    lineDraftRef.current = null;
    if (next !== 'select') setSelectedAnnId(null);
  };

  const addAnnotation = useCallback((annotation: PdfAnnotation) => {
    const page = currentRef.current;
    if (!page) return;
    pushHistory();
    setPages((prev) =>
      prev.map((item) => (item.id === page.id ? { ...item, annotations: [...item.annotations, annotation] } : item)),
    );
  }, [pushHistory]);

  const replaceAnnotation = useCallback((annotation: PdfAnnotation) => {
    const page = currentRef.current;
    if (!page) return;
    setPages((prev) =>
      prev.map((item) =>
        item.id === page.id
          ? { ...item, annotations: item.annotations.map((entry) => (entry.id === annotation.id ? annotation : entry)) }
          : item,
      ),
    );
  }, []);

  const deleteSelected = useCallback(() => {
    const page = currentRef.current;
    const annotationId = selectedAnnIdRef.current;
    if (!page || !annotationId) return;
    pushHistory();
    setPages((prev) =>
      prev.map((item) =>
        item.id === page.id
          ? { ...item, annotations: item.annotations.filter((entry) => entry.id !== annotationId) }
          : item,
      ),
    );
    setSelectedAnnId(null);
    markDirty(true);
  }, [markDirty, pushHistory]);

  const rotateCurrent = (direction: 1 | -1) => {
    const page = currentRef.current;
    if (!page || busyRef.current) return;
    pushHistory();
    setPages((prev) =>
      prev.map((item) => (item.id === page.id ? { ...item, delta: normalizeRotation(item.delta + direction * 90) } : item)),
    );
    markDirty(true);
  };

  const movePageBy = (offset: number) => {
    if (currentIndex < 0) return;
    const target = currentIndex + offset;
    if (target < 0 || target >= pages.length) return;
    pushHistory();
    setPages((prev) => arrayMove(prev, currentIndex, target));
    markDirty(true);
  };

  const duplicateCurrentPage = () => {
    const page = currentRef.current;
    if (!page || busyRef.current) return;
    pushHistory();
    const copy: PageState = {
      ...page,
      id: uid('pg'),
      annotations: page.annotations.map((ann) => ({ ...ann, id: uid(ann.type) })),
    };
    const next = [...pagesRef.current];
    next.splice(currentIndex + 1, 0, copy);
    setPages(next);
    setCurrentId(copy.id);
    setSelectedAnnId(null);
    markDirty(true);
    toast.success('Page duplicated', 'Press Save to keep the duplicated page.');
  };

  const insertBlankPage = () => {
    const page = currentRef.current;
    if (busyRef.current) return;
    pushHistory();
    const blank: PageState = {
      id: uid('pg'),
      sourceIndex: -1,
      baseRotation: 0,
      delta: 0,
      wPt: page ? page.wPt : 595.28,
      hPt: page ? page.hPt : 841.89,
      annotations: [],
    };
    const insertAt = currentIndex >= 0 ? currentIndex + 1 : pagesRef.current.length;
    const next = [...pagesRef.current];
    next.splice(insertAt, 0, blank);
    setPages(next);
    setCurrentId(blank.id);
    setSelectedAnnId(null);
    markDirty(true);
    toast.success('Blank page inserted', 'You can add text, images, signatures or drawings onto it.');
  };

  const deleteCurrentPage = () => {
    const page = currentRef.current;
    if (!page || busyRef.current) return;
    if (pagesRef.current.length <= 1) {
      toast.error('Keep at least one page', 'A PDF must contain at least one page.');
      return;
    }
    pushHistory();
    const index = pagesRef.current.findIndex((item) => item.id === page.id);
    const next = pagesRef.current.filter((item) => item.id !== page.id);
    setPages(next);
    const neighbour = next[Math.min(Math.max(index, 0), next.length - 1)];
    setCurrentId(neighbour.id);
    setSelectedAnnId(null);
    setDraftRect(null);
    markDirty(true);
    toast.success('Page removed', 'Press Save to write the change to the PDF.');
  };

  // Drag-and-drop reordering in the page rail.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handlePageDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = pages.findIndex((page) => page.id === active.id);
    const newIndex = pages.findIndex((page) => page.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    pushHistory();
    setPages((prev) => arrayMove(prev, oldIndex, newIndex));
    markDirty(true);
  };

  // -------------------------------------------------------------------------
  // Text, stamp, image & signature placement
  // -------------------------------------------------------------------------
  const applyText = (value: TextAnnotationValue) => {
    const existing = editingTextAnn;
    setTextOpen(false);
    setEditingTextAnn(null);
    if (existing) {
      pushHistory();
      replaceAnnotation({
        ...existing,
        text: value.text,
        fontSize: value.fontSize,
        color: value.color,
        bold: value.bold,
      });
      setTextColor(value.color);
      markDirty(true);
      toast.success('Text updated', 'Drag it into place or press Save.');
      return;
    }
    const page = currentRef.current;
    if (!page) return;
    const rotation = absRotation(page);
    const dims = displayDimensions(page.wPt, page.hPt, rotation);
    const anchor = displayPointToPdfFractions(dims.width * 0.28, dims.height * 0.45, rotation, page.wPt, page.hPt);
    const textDirectionLength = rotation === 90 || rotation === 270 ? page.hPt : page.wPt;
    const wrapPoints = 0.42 * dims.width;
    const annotation: PdfAnnotation = {
      id: uid('txt'),
      type: 'text',
      x: Math.min(0.98, Math.max(0, anchor.x)),
      y: Math.min(0.98, Math.max(0.02, anchor.y)),
      w: wrapPoints / page.wPt,
      h: 0,
      rotate: rotation,
      text: value.text,
      fontSize: value.fontSize,
      color: value.color,
      bold: value.bold,
      wrap: wrapPoints / textDirectionLength,
    };
    addAnnotation(annotation);
    setTextColor(value.color);
    setSelectedAnnId(annotation.id);
    setTool('select');
    markDirty(true);
    toast.success('Text added', 'Double-click to edit, drag to move, or press Delete to remove.');
  };

  const applyStamp = (stamp: { text: string; color: string }) => {
    setStampOpen(false);
    const page = currentRef.current;
    if (!page) return;
    const rotation = absRotation(page);
    const dims = displayDimensions(page.wPt, page.hPt, rotation);
    const widthPoints = Math.min(dims.width * 0.36, Math.max(110, stamp.text.length * 11 + 28));
    const heightPoints = 32;
    const anchor = displayPointToPdfFractions(
      dims.width * 0.5 - widthPoints / 2,
      dims.height * 0.3,
      rotation,
      page.wPt,
      page.hPt,
    );
    const annotation: PdfAnnotation = {
      id: uid('stm'),
      type: 'stamp',
      x: Math.min(0.95, Math.max(0.02, anchor.x)),
      y: Math.min(0.95, Math.max(0.02, anchor.y)),
      w: widthPoints / page.wPt,
      h: heightPoints / page.hPt,
      rotate: rotation,
      text: stamp.text,
      color: stamp.color,
    };
    addAnnotation(annotation);
    setSelectedAnnId(annotation.id);
    setTool('select');
    markDirty(true);
    toast.success('Stamp placed', 'Drag it into position and press Save to flatten.');
  };

  const handleInsertPdfImage = async (picked: File) => {
    const page = currentRef.current;
    if (!page) return;
    try {
      const { dataUrl, aspect } = await readImageNormalized(picked);
      const rotation = absRotation(page);
      const dims = displayDimensions(page.wPt, page.hPt, rotation);
      const widthPoints = dims.width * 0.3;
      const heightPoints = widthPoints * aspect;
      const anchor = displayPointToPdfFractions(
        dims.width * 0.5 - widthPoints / 2,
        dims.height * 0.55,
        rotation,
        page.wPt,
        page.hPt,
      );
      const annotation: PdfAnnotation = {
        id: uid('img'),
        type: 'image',
        x: Math.min(0.95, Math.max(0.02, anchor.x)),
        y: Math.min(0.95, Math.max(0.02, anchor.y)),
        w: widthPoints / page.wPt,
        h: heightPoints / page.hPt,
        rotate: rotation,
        dataUrl,
        aspect,
      };
      addAnnotation(annotation);
      setSelectedAnnId(annotation.id);
      setTool('select');
      markDirty(true);
      toast.success('Image placed', 'Drag it into position and press Save to flatten.');
    } catch (error) {
      toast.error('Could not place image', errMessage(error, 'Please choose a PNG, JPEG, WebP or GIF image.'));
    }
  };

  const resizeSelectedBox = (factor: number) => {
    if (!selectedAnnotation || (selectedAnnotation.type !== 'sign' && selectedAnnotation.type !== 'image' && selectedAnnotation.type !== 'stamp')) {
      return;
    }
    pushHistory();
    replaceAnnotation({
      ...selectedAnnotation,
      w: clamp01(Math.max(0.05, selectedAnnotation.w * factor)),
      h: clamp01(Math.max(0.02, selectedAnnotation.h * factor)),
    });
    markDirty(true);
  };

  const applySignature = (signature: SignatureResult) => {
    setSignOpen(false);
    const page = currentRef.current;
    if (!page) return;
    const rotation = absRotation(page);
    const dims = displayDimensions(page.wPt, page.hPt, rotation);
    const widthPoints = dims.width * 0.26;
    const heightPoints = widthPoints * signature.aspect;
    const anchor = displayPointToPdfFractions(
      dims.width * 0.5 - widthPoints / 2,
      dims.height * 0.74,
      rotation,
      page.wPt,
      page.hPt,
    );
    const annotation: PdfAnnotation = {
      id: uid('sig'),
      type: 'sign',
      x: Math.min(0.98, Math.max(0, anchor.x)),
      y: Math.min(0.98, Math.max(0, anchor.y)),
      w: widthPoints / page.wPt,
      h: heightPoints / page.hPt,
      rotate: rotation,
      dataUrl: signature.dataUrl,
      aspect: signature.aspect,
    };
    addAnnotation(annotation);
    setSelectedAnnId(annotation.id);
    setTool('select');
    markDirty(true);
    toast.success('Signature added', 'Drag it into place, then press Save to flatten it into the PDF.');
  };

  // -------------------------------------------------------------------------
  // Dragging annotations (Select tool)
  // -------------------------------------------------------------------------
  const beginDrag = (event: ReactPointerEvent<HTMLElement>, annotation: PdfAnnotation) => {
    if (tool !== 'select' || busyRef.current) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is a nice-to-have; dragging still works without it.
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      original: annotation,
      moved: false,
    };
    setSelectedAnnId(annotation.id);
  };

  const handleAnnotationMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const page = currentRef.current;
    if (!drag || !page || drag.pointerId !== event.pointerId) return;
    const dxCss = event.clientX - drag.startX;
    const dyCss = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dxCss) < 3 && Math.abs(dyCss) < 3) return;
    if (!drag.moved) {
      pushHistory();
      drag.moved = true;
    }
    const scale = displayCssRef.current.scale || 1;
    const moved = moveAnnotation(drag.original, { dx: dxCss / scale, dy: dyCss / scale }, absRotation(page), page.wPt, page.hPt);
    replaceAnnotation(moved);
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    if (drag.moved) markDirty(true);
  };

  // -------------------------------------------------------------------------
  // Drawing highlights, whiteout, ink, rect, line & arrow
  // -------------------------------------------------------------------------
  const overlayPoint = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(rect.width, Math.max(0, event.clientX - rect.left)),
      y: Math.min(rect.height, Math.max(0, event.clientY - rect.top)),
      width: rect.width,
      height: rect.height,
    };
  };

  const onOverlayPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (busyRef.current) return;
    if (tool === 'select') {
      if (event.target === event.currentTarget) setSelectedAnnId(null);
      return;
    }
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture failures.
    }
    const point = overlayPoint(event);
    const u = point.x / Math.max(1, point.width);
    const v = point.y / Math.max(1, point.height);
    setSelectedAnnId(null);

    if (tool === 'ink') {
      inkDraftRef.current = { pointerId: event.pointerId, points: [{ u, v }] };
      setDraftInk([{ u, v }]);
      return;
    }
    if (tool === 'line' || tool === 'arrow') {
      lineDraftRef.current = { pointerId: event.pointerId, u1: u, v1: v };
      setDraftLine({ u1: u, v1: v, u2: u, v2: v });
      return;
    }
    rectDraftRef.current = { pointerId: event.pointerId, startX: point.x, startY: point.y };
    setDraftRect({ u, v, w: 0, h: 0 });
  };

  const onOverlayPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const point = overlayPoint(event);
    const u = point.x / Math.max(1, point.width);
    const v = point.y / Math.max(1, point.height);

    const ink = inkDraftRef.current;
    if (ink && ink.pointerId === event.pointerId) {
      const last = ink.points[ink.points.length - 1];
      if (!last || Math.hypot((u - last.u) * point.width, (v - last.v) * point.height) >= 2.5) {
        ink.points.push({ u, v });
        setDraftInk([...ink.points]);
      }
      return;
    }

    const line = lineDraftRef.current;
    if (line && line.pointerId === event.pointerId) {
      setDraftLine({ u1: line.u1, v1: line.v1, u2: u, v2: v });
      return;
    }

    const draft = rectDraftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    const x0 = Math.min(draft.startX, point.x);
    const x1 = Math.max(draft.startX, point.x);
    const y0 = Math.min(draft.startY, point.y);
    const y1 = Math.max(draft.startY, point.y);
    setDraftRect({
      u: x0 / point.width,
      v: y0 / point.height,
      w: (x1 - x0) / point.width,
      h: (y1 - y0) / point.height,
    });
  };

  const onOverlayPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const page = currentRef.current;
    const overlay = overlayRef.current;
    const point = overlayPoint(event);

    const ink = inkDraftRef.current;
    if (ink && ink.pointerId === event.pointerId) {
      inkDraftRef.current = null;
      setDraftInk(null);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released.
      }
      if (!page || !ink.points.length) return;
      const rotation = absRotation(page);
      const dims = displayDimensions(page.wPt, page.hPt, rotation);
      const pdfPoints = ink.points.map((pt) =>
        displayPointToPdfFractions(pt.u * dims.width, pt.v * dims.height, rotation, page.wPt, page.hPt),
      );
      const annotation: PdfAnnotation = {
        id: uid('ink'),
        type: 'ink',
        x: pdfPoints[0].x,
        y: pdfPoints[0].y,
        w: 0,
        h: 0,
        points: pdfPoints,
        color: inkColor,
        strokeWidth,
      };
      addAnnotation(annotation);
      markDirty(true);
      return;
    }

    const line = lineDraftRef.current;
    if (line && line.pointerId === event.pointerId) {
      lineDraftRef.current = null;
      setDraftLine(null);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released.
      }
      if (!page || !overlay) return;
      const u2 = point.x / Math.max(1, point.width);
      const v2 = point.y / Math.max(1, point.height);
      if (Math.hypot((u2 - line.u1) * point.width, (v2 - line.v1) * point.height) < 8) return;
      const rotation = absRotation(page);
      const dims = displayDimensions(page.wPt, page.hPt, rotation);
      const p1 = displayPointToPdfFractions(line.u1 * dims.width, line.v1 * dims.height, rotation, page.wPt, page.hPt);
      const p2 = displayPointToPdfFractions(u2 * dims.width, v2 * dims.height, rotation, page.wPt, page.hPt);
      const annotation: PdfAnnotation = {
        id: uid('ln'),
        type: 'line',
        x: clamp01(p1.x),
        y: clamp01(p1.y),
        x2: clamp01(p2.x),
        y2: clamp01(p2.y),
        w: 0,
        h: 0,
        arrow: tool === 'arrow',
        color: inkColor,
        strokeWidth,
      };
      addAnnotation(annotation);
      markDirty(true);
      return;
    }

    const draft = rectDraftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    rectDraftRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    const x0 = Math.min(draft.startX, point.x);
    const x1 = Math.max(draft.startX, point.x);
    const y0 = Math.min(draft.startY, point.y);
    const y1 = Math.max(draft.startY, point.y);
    setDraftRect(null);
    if (!page || !overlay) return;
    const rect = overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (x1 - x0 < 6 || y1 - y0 < 6) return;
    const displayRect: DisplayRect = {
      u: x0 / rect.width,
      v: y0 / rect.height,
      w: (x1 - x0) / rect.width,
      h: (y1 - y0) / rect.height,
    };
    const pdfRect = clampPdfRect(displayRectToPdfRect(displayRect, absRotation(page), page.wPt, page.hPt));
    const annType = tool === 'whiteout' ? 'whiteout' : tool === 'rect' ? 'rect' : 'highlight';
    const annotation: PdfAnnotation = {
      id: uid(annType === 'whiteout' ? 'wo' : annType === 'rect' ? 'rc' : 'hl'),
      type: annType,
      ...pdfRect,
      ...(annType === 'whiteout'
        ? { fillColor: '#ffffff' }
        : annType === 'rect'
          ? { color: inkColor, strokeWidth }
          : { color: highlightColor }),
    };
    addAnnotation(annotation);
    markDirty(true);
  };

  const onOverlayPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (inkDraftRef.current?.pointerId === event.pointerId) {
      inkDraftRef.current = null;
      setDraftInk(null);
    }
    if (lineDraftRef.current?.pointerId === event.pointerId) {
      lineDraftRef.current = null;
      setDraftLine(null);
    }
    if (rectDraftRef.current?.pointerId === event.pointerId) {
      rectDraftRef.current = null;
      setDraftRect(null);
    }
  };

  // -------------------------------------------------------------------------
  // Save, split, download
  // -------------------------------------------------------------------------
  const save = async () => {
    if (!pdfDoc || busyRef.current || !dirtyRef.current) return;
    busyRef.current = 'save';
    setBusy('save');
    try {
      const bytes = await buildPdfFromPages(originalBytes, pagesRef.current.map(toExportPage));
      const blob = new Blob([new Uint8Array(bytes).buffer], { type: 'application/pdf' });
      const updated = await saveBinaryContent(fileRef.current.id, blob, fileRef.current.name);
      fileRef.current = updated;
      setFile(updated);
      markDirty(false);
      toast.success('PDF saved', `${updated.name} was updated with your changes.`);
      void refreshWorkspace();
    } catch (error) {
      toast.error(
        'Could not save the PDF',
        error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };
  saveRef.current = save;

  const undoRef = useRef(undo);
  const redoRef = useRef(redo);
  undoRef.current = undo;
  redoRef.current = redo;

  // Keyboard shortcuts: Delete removes the selected annotation, Ctrl/Cmd+S saves, Ctrl+Z/Y undo/redo, Esc deselects.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target) && (target!.tagName === 'INPUT' || target!.tagName === 'TEXTAREA' || target!.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveRef.current();
        return;
      }
      if (typing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoRef.current();
        else undoRef.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redoRef.current();
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedAnnIdRef.current) {
        event.preventDefault();
        deleteSelected();
      }
      if (event.key === 'Escape') {
        setSelectedAnnId(null);
        setDraftRect(null);
        setDraftInk(null);
        setDraftLine(null);
        rectDraftRef.current = null;
        inkDraftRef.current = null;
        lineDraftRef.current = null;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected]);

  const handleDownload = async () => {
    try {
      await downloadFileById(fileRef.current.id, fileRef.current.name);
    } catch (error) {
      toast.error('Download failed', error instanceof ApiError ? error.message : 'Please try again.');
    }
  };

  const handleConvertToDocx = async () => {
    if (busyRef.current) return;
    if (
      dirtyRef.current &&
      !window.confirm('Convert the saved PDF to Word? Unsaved changes on this page will be discarded unless you save first.')
    ) {
      return;
    }
    busyRef.current = 'convert';
    setBusy('convert');
    try {
      const res = await convertPdfToDocx(fileRef.current.id);
      toast.success('Converted to Word', `${res.file.name} was created in your library.`);
      void refreshWorkspace();
      navigate(`/edit/doc/${res.file.id}`);
    } catch (error) {
      toast.error('Conversion failed', errMessage(error, 'Could not convert this PDF to Word.'));
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const handleExtractPageText = async () => {
    if (!pdfDoc || !current) return;
    if (current.sourceIndex < 0) {
      setPageTextModal({ pageNumber: currentIndex + 1, text: '' });
      return;
    }
    try {
      const page = await pdfDoc.getPage(current.sourceIndex + 1);
      const content = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';
      for (const item of content.items as Array<{ str?: string; hasEOL?: boolean }>) {
        if (typeof item.str === 'string') {
          currentLine += item.str;
          if (item.hasEOL) {
            lines.push(currentLine.trimEnd());
            currentLine = '';
          } else {
            currentLine += ' ';
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trimEnd());
      setPageTextModal({ pageNumber: currentIndex + 1, text: lines.join('\n').trim() });
    } catch (error) {
      toast.error('Could not extract text', errMessage(error, 'Please try again.'));
    }
  };

  const stepZoom = (dir: -1 | 1) => {
    const active = zoomMode === 'fit' ? displayCss.scale || 1 : zoomMode;
    if (dir > 0) {
      const next = ZOOM_STEPS.find((z) => z > active + 0.04) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      setZoomMode(next);
    } else {
      const rev = [...ZOOM_STEPS].reverse();
      const next = rev.find((z) => z < active - 0.04) ?? ZOOM_STEPS[0];
      setZoomMode(next);
    }
  };

  const openSplit = () => {
    if (!ready || pagesRef.current.length === 0) return;
    if (pagesRef.current.length > MAX_PAGES_PER_SPLIT) {
      toast.error('Too many pages to split here', `This tool supports PDFs with up to ${MAX_PAGES_PER_SPLIT} pages.`);
      return;
    }
    setSplitError('');
    setSplitResult(null);
    setSplitOpen(true);
  };

  const closeSplit = () => {
    if (splitBusy) return;
    setSplitOpen(false);
    setSplitError('');
    setSplitResult(null);
  };

  const submitSplit = async (indices: number[], name: string) => {
    if (splitBusy) return;
    setSplitBusy(true);
    setSplitError('');
    try {
      const chosen = indices
        .map((index) => pagesRef.current[index])
        .filter((page): page is PageState => Boolean(page));
      if (!chosen.length) throw new Error('Choose at least one page.');
      const bytes = await buildPdfFromPages(originalBytes, chosen.map(toExportPage));
      const blob = new Blob([new Uint8Array(bytes).buffer], { type: 'application/pdf' });
      const created = await uploadGeneratedFile(blob, name, fileRef.current.folder);
      setSplitResult(created);
      toast.success('Split PDF created', `${created.name} is in your library.`);
      void refreshWorkspace();
    } catch (error) {
      setSplitError(errMessage(error, 'Could not create the split PDF.'));
    } finally {
      setSplitBusy(false);
    }
  };

  const downloadSplitResult = async (result: StoredFile) => {
    try {
      await downloadFileById(result.id, result.name);
    } catch (error) {
      toast.error('Download failed', errMessage(error, 'Please try again.'));
    }
  };

  const openSplitResult = () => {
    if (!splitResult) return;
    if (
      dirtyRef.current &&
      !window.confirm('Open the new PDF? Unsaved changes in the current document will be lost.')
    ) {
      return;
    }
    const target = splitResult;
    setSplitOpen(false);
    setSplitError('');
    setSplitResult(null);
    navigate(`/edit/pdf/${target.id}`);
  };

  // -------------------------------------------------------------------------
  // Annotation previews
  // -------------------------------------------------------------------------
  const renderAnnotation = (annotation: PdfAnnotation): ReactNode => {
    if (!current) return null;
    const page = current;
    const rotation = absRotation(page);
    const selected = annotation.id === selectedAnnId;
    const interactive = tool === 'select' && !busy;
    const pointerProps = interactive
      ? {
          onPointerDown: (event: ReactPointerEvent<HTMLElement>) => beginDrag(event, annotation),
          onPointerMove: handleAnnotationMove,
          onPointerUp: endDrag,
          onPointerCancel: endDrag,
        }
      : {};

    if (annotation.type === 'highlight') {
      const rect = pdfRectToDisplay(
        { x: annotation.x, y: annotation.y, w: annotation.w, h: annotation.h },
        rotation,
        page.wPt,
        page.hPt,
      );
      return (
        <div
          key={annotation.id}
          {...pointerProps}
          role={interactive ? 'button' : undefined}
          aria-label={interactive ? 'Highlight annotation' : undefined}
          title={interactive ? 'Drag to move · Delete to remove' : undefined}
          style={{
            position: 'absolute',
            left: `${rect.u * 100}%`,
            top: `${rect.v * 100}%`,
            width: `${rect.w * 100}%`,
            height: `${rect.h * 100}%`,
            backgroundColor: annotation.color || '#facc15',
            opacity: selected ? 0.55 : 0.38,
            mixBlendMode: 'multiply',
            borderRadius: 2,
            zIndex: selected ? 30 : 5,
            pointerEvents: interactive ? 'auto' : 'none',
            cursor: interactive ? 'grab' : 'default',
            touchAction: interactive ? 'none' : 'auto',
            outline: selected ? '2px solid #176b5b' : 'none',
            outlineOffset: 2,
          }}
        />
      );
    }

    if (annotation.type === 'whiteout') {
      const rect = pdfRectToDisplay(
        { x: annotation.x, y: annotation.y, w: annotation.w, h: annotation.h },
        rotation,
        page.wPt,
        page.hPt,
      );
      return (
        <div
          key={annotation.id}
          {...pointerProps}
          role={interactive ? 'button' : undefined}
          aria-label={interactive ? 'Whiteout box' : undefined}
          title={interactive ? 'Whiteout · Drag to move · Delete to remove' : undefined}
          style={{
            position: 'absolute',
            left: `${rect.u * 100}%`,
            top: `${rect.v * 100}%`,
            width: `${rect.w * 100}%`,
            height: `${rect.h * 100}%`,
            backgroundColor: annotation.fillColor || '#ffffff',
            zIndex: selected ? 30 : 6,
            pointerEvents: interactive ? 'auto' : 'none',
            cursor: interactive ? 'grab' : 'default',
            touchAction: interactive ? 'none' : 'auto',
            outline: selected ? '2px dashed #176b5b' : '1px dashed rgba(15,23,42,0.18)',
            outlineOffset: selected ? 2 : 0,
          }}
        />
      );
    }

    if (annotation.type === 'rect') {
      const rect = pdfRectToDisplay(
        { x: annotation.x, y: annotation.y, w: annotation.w, h: annotation.h },
        rotation,
        page.wPt,
        page.hPt,
      );
      const sw = Math.max(1, (annotation.strokeWidth ?? 2) * displayCss.scale);
      return (
        <div
          key={annotation.id}
          {...pointerProps}
          role={interactive ? 'button' : undefined}
          aria-label={interactive ? 'Rectangle annotation' : undefined}
          title={interactive ? 'Drag to move · Delete to remove' : undefined}
          style={{
            position: 'absolute',
            left: `${rect.u * 100}%`,
            top: `${rect.v * 100}%`,
            width: `${rect.w * 100}%`,
            height: `${rect.h * 100}%`,
            border: `${sw}px solid ${annotation.color || '#b91c1c'}`,
            backgroundColor: annotation.fillColor ? `${annotation.fillColor}29` : 'transparent',
            borderRadius: 2,
            zIndex: selected ? 30 : 8,
            pointerEvents: interactive ? 'auto' : 'none',
            cursor: interactive ? 'grab' : 'default',
            touchAction: interactive ? 'none' : 'auto',
            outline: selected ? '2px dashed #2bb596' : 'none',
            outlineOffset: 3,
          }}
        />
      );
    }

    if (annotation.type === 'ink') {
      const pts = annotation.points || [];
      if (!pts.length) return null;
      const scale = displayCss.scale || 1;
      const displayPts = pts.map((pt) => {
        const d = pdfToDisplay(pt.x * page.wPt, pt.y * page.hPt, rotation, page.wPt, page.hPt);
        return { x: d.dx * scale, y: d.dy * scale };
      });
      const pathD =
        displayPts.length === 1
          ? `M ${displayPts[0].x} ${displayPts[0].y} L ${displayPts[0].x + 0.5} ${displayPts[0].y}`
          : displayPts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
      const sw = Math.max(1.5, (annotation.strokeWidth ?? 2.5) * scale);
      return (
        <svg
          key={annotation.id}
          width={displayCss.width}
          height={displayCss.height}
          viewBox={`0 0 ${Math.max(1, displayCss.width)} ${Math.max(1, displayCss.height)}`}
          className="absolute inset-0 overflow-visible"
          style={{ pointerEvents: 'none', zIndex: selected ? 30 : 9 }}
        >
          <path
            d={pathD}
            fill="none"
            stroke={annotation.color || '#111827'}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={selected ? { filter: 'drop-shadow(0 0 3px #176b5b)' } : undefined}
          />
          {interactive && (
            <path
              {...(pointerProps as unknown as React.SVGProps<SVGPathElement>)}
              d={pathD}
              fill="none"
              stroke="transparent"
              strokeWidth={Math.max(16, sw + 12)}
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ pointerEvents: 'stroke', cursor: 'grab', touchAction: 'none' }}
            />
          )}
        </svg>
      );
    }

    if (annotation.type === 'line') {
      const scale = displayCss.scale || 1;
      const p1 = pdfToDisplay(annotation.x * page.wPt, annotation.y * page.hPt, rotation, page.wPt, page.hPt);
      const p2 = pdfToDisplay(
        (annotation.x2 ?? annotation.x) * page.wPt,
        (annotation.y2 ?? annotation.y) * page.hPt,
        rotation,
        page.wPt,
        page.hPt,
      );
      const x1 = p1.dx * scale;
      const y1 = p1.dy * scale;
      const x2 = p2.dx * scale;
      const y2 = p2.dy * scale;
      const sw = Math.max(1.5, (annotation.strokeWidth ?? 2.2) * scale);
      const color = annotation.color || '#b91c1c';
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(9, sw * 4.2);
      const spread = 0.45;
      const ax1 = x2 - headLen * Math.cos(angle - spread);
      const ay1 = y2 - headLen * Math.sin(angle - spread);
      const ax2 = x2 - headLen * Math.cos(angle + spread);
      const ay2 = y2 - headLen * Math.sin(angle + spread);
      return (
        <svg
          key={annotation.id}
          width={displayCss.width}
          height={displayCss.height}
          viewBox={`0 0 ${Math.max(1, displayCss.width)} ${Math.max(1, displayCss.height)}`}
          className="absolute inset-0 overflow-visible"
          style={{ pointerEvents: 'none', zIndex: selected ? 30 : 9 }}
        >
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={color}
            strokeWidth={sw}
            strokeLinecap="round"
            style={selected ? { filter: 'drop-shadow(0 0 3px #176b5b)' } : undefined}
          />
          {annotation.arrow && (
            <polyline
              points={`${ax1},${ay1} ${x2},${y2} ${ax2},${ay2}`}
              fill="none"
              stroke={color}
              strokeWidth={sw}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {interactive && (
            <line
              {...(pointerProps as unknown as React.SVGProps<SVGLineElement>)}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke="transparent"
              strokeWidth={Math.max(16, sw + 12)}
              strokeLinecap="round"
              style={{ pointerEvents: 'stroke', cursor: 'grab', touchAction: 'none' }}
            />
          )}
        </svg>
      );
    }

    if (annotation.type === 'text') {
      const anchor = pdfToDisplay(annotation.x * page.wPt, annotation.y * page.hPt, rotation, page.wPt, page.hPt);
      const theta = normalizeRotation(annotation.rotate ?? 0);
      const cssAngle = rotation - theta;
      const scale = displayCss.scale;
      const fontPx = Math.max(4, (annotation.fontSize ?? 14) * scale);
      const textDirectionLength = theta === 90 || theta === 270 ? page.hPt : page.wPt;
      const wrapPx = annotation.wrap ? Math.max(24, annotation.wrap * textDirectionLength) * scale : undefined;
      return (
        <div
          key={annotation.id}
          style={{
            position: 'absolute',
            left: anchor.dx * scale,
            top: anchor.dy * scale,
            width: 0,
            height: 0,
            transform: `rotate(${cssAngle}deg)`,
            transformOrigin: '0 0',
            zIndex: selected ? 30 : 10,
            pointerEvents: 'none',
          }}
        >
          <div
            {...pointerProps}
            onDoubleClick={
              interactive
                ? (event) => {
                    event.stopPropagation();
                    setEditingTextAnn(annotation);
                    setTextOpen(true);
                  }
                : undefined
            }
            role={interactive ? 'button' : undefined}
            aria-label={interactive ? `Text annotation: ${annotation.text || ''}` : undefined}
            title={interactive ? 'Drag to move · Double-click to edit · Delete to remove' : undefined}
            style={{
              position: 'absolute',
              left: 0,
              top: -0.87 * fontPx,
              width: wrapPx ? `${wrapPx}px` : 'max-content',
              maxWidth: wrapPx ? `${wrapPx}px` : undefined,
              fontFamily: 'Helvetica, Arial, sans-serif',
              fontSize: fontPx,
              lineHeight: 1.28,
              fontWeight: annotation.bold ? 700 : 400,
              color: annotation.color || '#111827',
              whiteSpace: wrapPx ? 'pre-wrap' : 'pre',
              overflowWrap: 'break-word',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              cursor: interactive ? 'grab' : 'default',
              pointerEvents: interactive ? 'auto' : 'none',
              touchAction: 'none',
              outline: selected ? '2px dashed #2bb596' : 'none',
              outlineOffset: 5,
              borderRadius: 3,
            }}
          >
            {annotation.text}
          </div>
        </div>
      );
    }

    if (annotation.type === 'stamp') {
      const theta = normalizeRotation(annotation.rotate ?? 0);
      const radians = (theta * Math.PI) / 180;
      const widthPoints = annotation.w * page.wPt;
      const heightPoints = annotation.h * page.hPt;
      const anchor = pdfToDisplay(annotation.x * page.wPt, annotation.y * page.hPt, rotation, page.wPt, page.hPt);
      const up = pdfVectorToDisplay(-Math.sin(radians), Math.cos(radians), rotation);
      const scale = displayCss.scale;
      const cssAngle = rotation - theta;
      const color = annotation.color || '#047857';
      return (
        <div
          key={annotation.id}
          {...pointerProps}
          role={interactive ? 'button' : undefined}
          aria-label={interactive ? `Stamp: ${annotation.text || ''}` : undefined}
          title={interactive ? 'Drag to move · Delete to remove' : undefined}
          style={{
            position: 'absolute',
            left: (anchor.dx + up.dx * heightPoints) * scale,
            top: (anchor.dy + up.dy * heightPoints) * scale,
            width: widthPoints * scale,
            height: heightPoints * scale,
            transform: `rotate(${cssAngle}deg)`,
            transformOrigin: '0 0',
            border: `${Math.max(1.5, 2 * scale)}px solid ${color}`,
            backgroundColor: `${color}1a`,
            color,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'Helvetica, Arial, sans-serif',
            fontWeight: 800,
            fontSize: Math.max(8, Math.min(18, heightPoints * 0.48) * scale),
            letterSpacing: '0.06em',
            zIndex: selected ? 30 : 10,
            pointerEvents: interactive ? 'auto' : 'none',
            cursor: interactive ? 'grab' : 'default',
            touchAction: 'none',
            outline: selected ? '2px dashed #2bb596' : 'none',
            outlineOffset: 4,
            borderRadius: 3,
            userSelect: 'none',
          }}
        >
          {annotation.text}
        </div>
      );
    }

    if (annotation.type === 'sign' || annotation.type === 'image') {
      if (!annotation.dataUrl) return null;
      const theta = normalizeRotation(annotation.rotate ?? 0);
      const radians = (theta * Math.PI) / 180;
      const widthPoints = annotation.w * page.wPt;
      const heightPoints = annotation.h * page.hPt;
      const anchor = pdfToDisplay(annotation.x * page.wPt, annotation.y * page.hPt, rotation, page.wPt, page.hPt);
      const up = pdfVectorToDisplay(-Math.sin(radians), Math.cos(radians), rotation);
      const scale = displayCss.scale;
      const cssAngle = rotation - theta;
      return (
        <div
          key={annotation.id}
          {...pointerProps}
          role={interactive ? 'button' : undefined}
          aria-label={interactive ? 'Signature annotation' : undefined}
          title={interactive ? 'Drag to move · Delete to remove' : undefined}
          style={{
            position: 'absolute',
            left: (anchor.dx + up.dx * heightPoints) * scale,
            top: (anchor.dy + up.dy * heightPoints) * scale,
            width: widthPoints * scale,
            height: heightPoints * scale,
            transform: `rotate(${cssAngle}deg)`,
            transformOrigin: '0 0',
            zIndex: selected ? 30 : 10,
            pointerEvents: interactive ? 'auto' : 'none',
            cursor: interactive ? 'grab' : 'default',
            touchAction: 'none',
            outline: selected ? '2px dashed #2bb596' : 'none',
            outlineOffset: 4,
            borderRadius: 2,
          }}
        >
          <img src={annotation.dataUrl} alt="" draggable={false} className="pointer-events-none h-full w-full select-none" />
        </div>
      );
    }

    return null;
  };

  // -------------------------------------------------------------------------
  // Chrome
  // -------------------------------------------------------------------------
  const statusNode = loadError ? null : busy === 'save' ? (
    <>
      <Spinner className="h-3.5 w-3.5" /> Saving…
    </>
  ) : dirty ? (
    <>
      <CircleDot className="h-3.5 w-3.5 text-gold" /> Unsaved changes
    </>
  ) : pdfDoc ? (
    <>
      <Check className="h-3.5 w-3.5 text-brand" /> All changes saved
    </>
  ) : (
    <>
      <Spinner className="h-3.5 w-3.5" /> Opening PDF…
    </>
  );

  const actions = (
    <>
      <button
        type="button"
        className="btn-secondary h-9 gap-1.5 rounded-xl px-3 py-2 text-xs"
        onClick={() => void handleConvertToDocx()}
        disabled={!ready || Boolean(busy)}
        title="Convert this PDF into an editable Word (.docx) document"
      >
        {busy === 'convert' ? <Spinner className="h-3.5 w-3.5" /> : <FileType2 className="h-3.5 w-3.5 text-brand" />}
        {busy === 'convert' ? 'Converting…' : 'Edit as Word'}
      </button>
      <button
        type="button"
        className="btn-secondary h-9 gap-1.5 rounded-xl px-3 py-2 text-xs"
        onClick={() => void handleDownload()}
        disabled={!ready}
        title="Download the saved PDF"
      >
        <Download className="h-3.5 w-3.5" /> Download
      </button>
      <button
        type="button"
        className="btn-primary h-9 gap-1.5 rounded-xl px-3.5 py-2 text-xs"
        onClick={() => void save()}
        disabled={!ready || Boolean(busy) || !dirty || pages.length === 0}
        title="Save changes to this PDF (Ctrl+S)"
      >
        {busy === 'save' ? <Spinner className="h-3.5 w-3.5 text-brand-fg" /> : <Save className="h-3.5 w-3.5" />}
        {busy === 'save' ? 'Saving…' : 'Save'}
      </button>
    </>
  );

  const pageDims = current
    ? `${Math.round(current.wPt)} × ${Math.round(current.hPt)} pt${absRotation(current) ? ` · rotated ${absRotation(current)}°` : ''}`
    : '';

  return (
    <div className="min-h-dvh bg-canvas">
      <EditorHeader file={file} status={statusNode} actions={actions} />

      <div className="mx-auto w-full max-w-[86rem] px-3 pb-12 pt-4 sm:px-5 sm:pt-5">
        <div className="lg:grid lg:grid-cols-[12.75rem_minmax(0,1fr)] lg:items-start lg:gap-5">
          {/* ------------------------------------------------------------ */}
          {/* Page rail                                                    */}
          {/* ------------------------------------------------------------ */}
          <aside className="min-w-0 lg:sticky lg:top-[4.6rem]">
            <div className="mb-2 flex items-center justify-between px-1">
              <p className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-faint">
                Pages{pages.length ? ` · ${pages.length}` : ''}
              </p>
              <p className="hidden text-[10.5px] font-semibold text-faint lg:block">Drag to reorder</p>
              <p className="text-[10.5px] font-semibold text-faint lg:hidden">Hold & drag to reorder</p>
            </div>
            {pdfDoc && pages.length > 0 ? (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handlePageDragEnd}>
                <SortableContext items={pages.map((page) => page.id)} strategy={rectSortingStrategy}>
                  <div className="scrollbar-slim flex gap-2.5 overflow-x-auto pb-2 lg:max-h-[calc(100dvh-10rem)] lg:flex-col lg:gap-2.5 lg:overflow-x-hidden lg:overflow-y-auto lg:pb-2 lg:pr-1.5">
                    {pages.map((page, index) => (
                      <SortablePageCard
                        key={page.id}
                        page={page}
                        index={index}
                        pdfDoc={pdfDoc}
                        isCurrent={page.id === currentId}
                        onSelect={() => selectPage(page.id)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            ) : (
              <div className="rounded-2xl border border-dashed border-line px-3 py-6 text-center text-xs text-muted">
                Page thumbnails appear here once the PDF opens.
              </div>
            )}
          </aside>

          {/* ------------------------------------------------------------ */}
          {/* Viewer column                                                */}
          {/* ------------------------------------------------------------ */}
          <div className="mt-4 min-w-0 lg:mt-0">
            {/* Tools */}
            <input
              ref={pdfImageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
              aria-label="Insert image onto PDF page"
              tabIndex={-1}
              className="sr-only"
              onChange={(event) => {
                const picked = event.target.files?.[0];
                event.target.value = '';
                if (picked) void handleInsertPdfImage(picked);
              }}
            />
            <div className="rounded-2xl border border-line bg-surface p-1.5 shadow-card">
              <div className="scrollbar-slim flex items-center gap-1 overflow-x-auto">
                <BarButton
                  label="Undo"
                  icon={<Undo2 className="h-[17px] w-[17px]" />}
                  onClick={undo}
                  disabled={!ready || undoCount === 0 || Boolean(busy)}
                  title="Undo (Ctrl+Z)"
                />
                <BarButton
                  label="Redo"
                  icon={<Redo2 className="h-[17px] w-[17px]" />}
                  onClick={redo}
                  disabled={!ready || redoCount === 0 || Boolean(busy)}
                  title="Redo (Ctrl+Y)"
                />
                <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                <BarButton
                  label="Select"
                  icon={<MousePointer2 className="h-[17px] w-[17px]" />}
                  active={tool === 'select'}
                  onClick={() => changeTool('select')}
                  disabled={!ready || Boolean(busy)}
                  title="Select and move annotations"
                />
                <BarButton
                  label="Highlight"
                  icon={<Highlighter className="h-[17px] w-[17px]" />}
                  active={tool === 'highlight'}
                  onClick={() => changeTool('highlight')}
                  disabled={!ready || Boolean(busy)}
                  title="Drag on the page to highlight"
                />
                <BarButton
                  label="Draw"
                  icon={<PenLine className="h-[17px] w-[17px]" />}
                  active={tool === 'ink'}
                  onClick={() => changeTool('ink')}
                  disabled={!ready || Boolean(busy)}
                  title="Freehand pen drawing"
                />
                <BarButton
                  label="Whiteout"
                  icon={<Eraser className="h-[17px] w-[17px]" />}
                  active={tool === 'whiteout'}
                  onClick={() => changeTool('whiteout')}
                  disabled={!ready || Boolean(busy)}
                  title="Cover or erase existing PDF text/content"
                />
                <BarButton
                  label="Box"
                  icon={<Square className="h-[16px] w-[16px]" />}
                  active={tool === 'rect'}
                  onClick={() => changeTool('rect')}
                  disabled={!ready || Boolean(busy)}
                  title="Draw a rectangle outline"
                />
                <BarButton
                  label="Line"
                  icon={<Minus className="h-[17px] w-[17px]" />}
                  active={tool === 'line'}
                  onClick={() => changeTool('line')}
                  disabled={!ready || Boolean(busy)}
                  title="Draw a straight line"
                />
                <BarButton
                  label="Arrow"
                  icon={<ArrowUpRight className="h-[17px] w-[17px]" />}
                  active={tool === 'arrow'}
                  onClick={() => changeTool('arrow')}
                  disabled={!ready || Boolean(busy)}
                  title="Draw a pointer arrow"
                />
                {tool === 'highlight' && (
                  <div className="flex shrink-0 items-center gap-1.5 pl-1.5 pr-1">
                    {HIGHLIGHT_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setHighlightColor(color)}
                        aria-label={`Highlight colour ${color}`}
                        aria-pressed={highlightColor === color}
                        className={clsx(
                          'h-6 w-6 rounded-full border transition-transform hover:scale-110',
                          highlightColor === color
                            ? 'scale-110 border-brand ring-2 ring-brand/30 ring-offset-2 ring-offset-surface'
                            : 'border-black/15',
                        )}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                )}
                {(tool === 'ink' || tool === 'rect' || tool === 'line' || tool === 'arrow') && (
                  <div className="flex shrink-0 items-center gap-1.5 pl-1.5 pr-1">
                    {INK_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setInkColor(color)}
                        aria-label={`Stroke colour ${color}`}
                        aria-pressed={inkColor === color}
                        className={clsx(
                          'h-5 w-5 rounded-full border transition-transform hover:scale-110',
                          inkColor === color
                            ? 'scale-110 border-brand ring-2 ring-brand/30 ring-offset-2 ring-offset-surface'
                            : 'border-black/15',
                        )}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                    <select
                      aria-label="Stroke width"
                      value={strokeWidth}
                      onChange={(e) => setStrokeWidth(Number(e.target.value))}
                      className="ml-1 h-7 rounded-lg border border-line bg-surface px-1.5 text-[11px] font-bold text-ink outline-none"
                    >
                      {STROKE_WIDTHS.map((sw) => (
                        <option key={sw.value} value={sw.value}>{sw.label}</option>
                      ))}
                    </select>
                  </div>
                )}
                <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                <BarButton
                  label="Text"
                  icon={<Type className="h-[17px] w-[17px]" />}
                  onClick={() => {
                    setEditingTextAnn(null);
                    setTextOpen(true);
                  }}
                  disabled={!ready || Boolean(busy)}
                  title="Add a text annotation"
                />
                <BarButton
                  label="Stamp"
                  icon={<Stamp className="h-[17px] w-[17px]" />}
                  onClick={() => setStampOpen(true)}
                  disabled={!ready || Boolean(busy)}
                  title="Place a stamp (Approved, Confidential, Draft...)"
                />
                <BarButton
                  label="Sign"
                  icon={<PenTool className="h-[17px] w-[17px]" />}
                  onClick={() => setSignOpen(true)}
                  disabled={!ready || Boolean(busy)}
                  title="Draw and place a signature"
                />
                <BarButton
                  label="Image"
                  icon={<ImagePlus className="h-[17px] w-[17px]" />}
                  onClick={() => pdfImageInputRef.current?.click()}
                  disabled={!ready || Boolean(busy)}
                  title="Insert an image onto the current page"
                />
                {selectedAnnotation && (
                  <>
                    <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                    {selectedAnnotation.type === 'text' && (
                      <BarButton
                        label="Edit"
                        icon={<Pencil className="h-[16px] w-[16px]" />}
                        onClick={() => {
                          setEditingTextAnn(selectedAnnotation);
                          setTextOpen(true);
                        }}
                        disabled={Boolean(busy)}
                        title="Edit this text annotation"
                      />
                    )}
                    {(selectedAnnotation.type === 'sign' ||
                      selectedAnnotation.type === 'image' ||
                      selectedAnnotation.type === 'stamp') && (
                      <>
                        <BarButton
                          label="Smaller"
                          icon={<ZoomOut className="h-[15px] w-[15px]" />}
                          onClick={() => resizeSelectedBox(0.82)}
                          disabled={Boolean(busy)}
                        />
                        <BarButton
                          label="Larger"
                          icon={<ZoomIn className="h-[15px] w-[15px]" />}
                          onClick={() => resizeSelectedBox(1.2)}
                          disabled={Boolean(busy)}
                        />
                      </>
                    )}
                    <BarButton
                      label="Delete"
                      icon={<Trash2 className="h-[17px] w-[17px]" />}
                      danger
                      onClick={deleteSelected}
                      disabled={Boolean(busy)}
                      title="Delete the selected annotation (Delete)"
                    />
                  </>
                )}
              </div>

              <div className="scrollbar-slim mt-1.5 flex items-center gap-1 overflow-x-auto border-t border-line pt-1.5">
                <BarButton
                  label="Prev"
                  icon={<ChevronLeft className="h-[17px] w-[17px]" />}
                  onClick={() => goRelative(-1)}
                  disabled={!ready || currentIndex <= 0}
                  title="Previous page"
                />
                <span className="shrink-0 px-1 text-xs font-extrabold tabular-nums text-ink">
                  {pages.length ? `${currentIndex + 1} / ${pages.length}` : '– / –'}
                </span>
                <BarButton
                  label="Next"
                  icon={<ChevronRight className="h-[17px] w-[17px]" />}
                  onClick={() => goRelative(1)}
                  disabled={!ready || currentIndex >= pages.length - 1}
                  title="Next page"
                />
                <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                <BarButton
                  label="Rotate left"
                  icon={<RotateCcw className="h-[17px] w-[17px]" />}
                  onClick={() => rotateCurrent(-1)}
                  disabled={!ready || Boolean(busy)}
                  title="Rotate this page 90° counter-clockwise"
                />
                <BarButton
                  label="Rotate right"
                  icon={<RotateCw className="h-[17px] w-[17px]" />}
                  onClick={() => rotateCurrent(1)}
                  disabled={!ready || Boolean(busy)}
                  title="Rotate this page 90° clockwise"
                />
                <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                <BarButton
                  label="Earlier"
                  icon={<ArrowUp className="h-[17px] w-[17px]" />}
                  onClick={() => movePageBy(-1)}
                  disabled={!ready || currentIndex <= 0 || Boolean(busy)}
                  title="Move this page earlier"
                />
                <BarButton
                  label="Later"
                  icon={<ArrowDown className="h-[17px] w-[17px]" />}
                  onClick={() => movePageBy(1)}
                  disabled={!ready || currentIndex < 0 || currentIndex >= pages.length - 1 || Boolean(busy)}
                  title="Move this page later"
                />
                <BarButton
                  label="Duplicate"
                  icon={<CopyPlus className="h-[16px] w-[16px]" />}
                  onClick={duplicateCurrentPage}
                  disabled={!ready || Boolean(busy)}
                  title="Duplicate this page"
                />
                <BarButton
                  label="Blank page"
                  icon={<FilePlus2 className="h-[16px] w-[16px]" />}
                  onClick={insertBlankPage}
                  disabled={!ready || Boolean(busy)}
                  title="Insert a blank page after the current page"
                />
                <BarButton
                  label="Delete page"
                  icon={<Trash2 className="h-[17px] w-[17px]" />}
                  danger
                  onClick={deleteCurrentPage}
                  disabled={!ready || pages.length <= 1 || Boolean(busy)}
                  title="Remove this page from the PDF"
                />
                <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                <BarButton
                  label=""
                  icon={<ZoomOut className="h-[16px] w-[16px]" />}
                  onClick={() => stepZoom(-1)}
                  disabled={!ready}
                  title="Zoom out"
                />
                <select
                  aria-label="PDF zoom"
                  value={zoomMode === 'fit' ? 'fit' : String(zoomMode)}
                  onChange={(e) => setZoomMode(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}
                  disabled={!ready}
                  className="h-8 rounded-xl border border-line bg-surface px-2 text-xs font-bold text-ink outline-none"
                >
                  <option value="fit">Fit</option>
                  {ZOOM_STEPS.map((z) => (
                    <option key={z} value={String(z)}>{Math.round(z * 100)}%</option>
                  ))}
                </select>
                <BarButton
                  label=""
                  icon={<ZoomIn className="h-[16px] w-[16px]" />}
                  onClick={() => stepZoom(1)}
                  disabled={!ready}
                  title="Zoom in"
                />
                <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden="true" />
                <BarButton
                  label="Page text"
                  icon={<FileText className="h-[16px] w-[16px]" />}
                  onClick={() => void handleExtractPageText()}
                  disabled={!ready || Boolean(busy)}
                  title="Inspect and copy selectable text from this page"
                />
                <BarButton
                  label="Split…"
                  icon={<Scissors className="h-[17px] w-[17px]" />}
                  onClick={openSplit}
                  disabled={!ready || Boolean(busy)}
                  title="Save selected pages as a new PDF"
                />
                <Link
                  to="/tools"
                  onClick={(event) => {
                    if (dirtyRef.current && !window.confirm('Leave this PDF and open Tools? Unsaved changes will be lost.')) {
                      event.preventDefault();
                    }
                  }}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-bold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
                  title="Combine this PDF with others using the Merge tool"
                >
                  <Combine className="h-[17px] w-[17px]" />
                  <span>Merge…</span>
                </Link>
              </div>
            </div>

            {/* Stage */}
            <div className="mt-3 rounded-[1.5rem] border border-line bg-stage p-2.5 sm:p-5">
              <div
                ref={stageRef}
                className={clsx(
                  'scrollbar-slim flex min-h-[17rem] w-full',
                  zoomMode === 'fit' ? 'justify-center overflow-hidden' : 'justify-start overflow-auto sm:justify-center',
                )}
              >
                {loadError ? (
                  <div className="flex max-w-sm flex-col items-center gap-3 py-12 text-center">
                    <AlertCircle className="h-8 w-8 text-clay" />
                    <p className="text-sm font-semibold leading-relaxed text-ink">{loadError}</p>
                    <div className="flex flex-wrap justify-center gap-2">
                      <Link to="/" className="btn-secondary h-9 rounded-xl px-3.5 py-2 text-xs">
                        Back to files
                      </Link>
                      <button type="button" className="btn-primary h-9 rounded-xl px-3.5 py-2 text-xs" onClick={onReload}>
                        <RefreshCw className="h-3.5 w-3.5" /> Try again
                      </button>
                    </div>
                  </div>
                ) : !pdfDoc || !current ? (
                  <div className="w-full py-8">
                    <PageLoader label="Opening your PDF…" />
                  </div>
                ) : renderError ? (
                  <div className="flex max-w-sm flex-col items-center gap-3 py-12 text-center">
                    <AlertCircle className="h-8 w-8 text-clay" />
                    <p className="text-sm font-semibold leading-relaxed text-ink">{renderError}</p>
                    <button
                      type="button"
                      className="btn-secondary h-9 rounded-xl px-3.5 py-2 text-xs"
                      onClick={() => setRenderNonce((value) => value + 1)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Retry rendering
                    </button>
                  </div>
                ) : (
                  <div
                    className="relative h-fit shrink-0 rounded-lg bg-white shadow-pop ring-1 ring-black/10"
                    style={{ width: displayCss.width || 320, height: displayCss.height || 440 }}
                  >
                    <canvas
                      ref={canvasRef}
                      className="block h-full w-full select-none"
                      aria-label={`Page ${currentIndex + 1} of ${pages.length}`}
                    />
                    <div
                      ref={overlayRef}
                      className={clsx('absolute inset-0 select-none', tool === 'select' ? 'cursor-default' : 'cursor-crosshair')}
                      style={{ touchAction: tool !== 'select' ? 'none' : undefined }}
                      onPointerDown={onOverlayPointerDown}
                      onPointerMove={onOverlayPointerMove}
                      onPointerUp={onOverlayPointerUp}
                      onPointerCancel={onOverlayPointerCancel}
                    >
                      {current.annotations.map((annotation) => renderAnnotation(annotation))}
                      {draftRect && (
                        <div
                          className="pointer-events-none absolute rounded-sm"
                          style={{
                            left: `${draftRect.u * 100}%`,
                            top: `${draftRect.v * 100}%`,
                            width: `${draftRect.w * 100}%`,
                            height: `${draftRect.h * 100}%`,
                            backgroundColor:
                              tool === 'whiteout'
                                ? '#ffffff'
                                : tool === 'rect'
                                  ? 'transparent'
                                  : highlightColor,
                            opacity: tool === 'highlight' ? 0.42 : 1,
                            border:
                              tool === 'rect'
                                ? `${Math.max(1.5, strokeWidth * displayCss.scale)}px solid ${inkColor}`
                                : undefined,
                            outline: tool !== 'rect' ? '2px dashed #176b5b' : undefined,
                            zIndex: 40,
                          }}
                        />
                      )}
                      {draftInk && draftInk.length > 0 && (
                        <svg
                          width={displayCss.width}
                          height={displayCss.height}
                          viewBox={`0 0 ${Math.max(1, displayCss.width)} ${Math.max(1, displayCss.height)}`}
                          className="pointer-events-none absolute inset-0"
                          style={{ zIndex: 40 }}
                        >
                          <path
                            d={draftInk
                              .map(
                                (pt, idx) =>
                                  `${idx === 0 ? 'M' : 'L'} ${(pt.u * displayCss.width).toFixed(1)} ${(pt.v * displayCss.height).toFixed(1)}`,
                              )
                              .join(' ')}
                            fill="none"
                            stroke={inkColor}
                            strokeWidth={Math.max(1.5, strokeWidth * displayCss.scale)}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                      {draftLine && (
                        <svg
                          width={displayCss.width}
                          height={displayCss.height}
                          viewBox={`0 0 ${Math.max(1, displayCss.width)} ${Math.max(1, displayCss.height)}`}
                          className="pointer-events-none absolute inset-0"
                          style={{ zIndex: 40 }}
                        >
                          <line
                            x1={draftLine.u1 * displayCss.width}
                            y1={draftLine.v1 * displayCss.height}
                            x2={draftLine.u2 * displayCss.width}
                            y2={draftLine.v2 * displayCss.height}
                            stroke={inkColor}
                            strokeWidth={Math.max(1.5, strokeWidth * displayCss.scale)}
                            strokeLinecap="round"
                          />
                        </svg>
                      )}
                    </div>
                    {rendering && (
                      <div className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1.5 rounded-full bg-ink/80 px-2.5 py-1 text-[11px] font-bold text-canvas backdrop-blur">
                        <Spinner className="h-3 w-3 text-canvas" /> Rendering
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-[11.5px] text-muted">
              <p>
                {current ? (
                  <>
                    Page <span className="font-bold tabular-nums text-ink">{currentIndex + 1}</span> of{' '}
                    <span className="font-bold tabular-nums text-ink">{pages.length}</span> · {pageDims} ·{' '}
                    {current.annotations.length} {current.annotations.length === 1 ? 'annotation' : 'annotations'}
                  </>
                ) : (
                  'Opening document…'
                )}
              </p>
              <p className="text-faint">Annotations are flattened into the PDF when you press Save.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Modals */}
      {textOpen && (
        <AddTextModal
          defaultColor={textColor}
          initialValue={
            editingTextAnn
              ? {
                  text: editingTextAnn.text || '',
                  fontSize: editingTextAnn.fontSize ?? 14,
                  color: editingTextAnn.color || '#111827',
                  bold: Boolean(editingTextAnn.bold),
                }
              : null
          }
          onClose={() => {
            setTextOpen(false);
            setEditingTextAnn(null);
          }}
          onAdd={applyText}
        />
      )}
      {stampOpen && <AddStampModal onClose={() => setStampOpen(false)} onAdd={applyStamp} />}
      {pageTextModal && (
        <PageTextModal
          pageNumber={pageTextModal.pageNumber}
          text={pageTextModal.text}
          onClose={() => setPageTextModal(null)}
        />
      )}
      <SignaturePad open={signOpen} onClose={() => setSignOpen(false)} onApply={applySignature} />
      {splitOpen && (
        <SplitPdfModal
          pageCount={pages.length}
          initialSelected={currentIndex >= 0 ? [currentIndex] : [0]}
          defaultName={splitDefaultName}
          busy={splitBusy}
          error={splitError}
          result={splitResult}
          onClose={closeSplit}
          onSubmit={(indices, name) => void submitSplit(indices, name)}
          onDownloadResult={() => {
            if (splitResult) void downloadSplitResult(splitResult);
          }}
          onOpenResult={openSplitResult}
          onSplitAnother={() => {
            setSplitResult(null);
            setSplitError('');
          }}
        />
      )}
    </div>
  );
}

function errMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

// ===========================================================================
// Toolbar button
// ===========================================================================
function BarButton({
  label,
  icon,
  active,
  danger,
  onClick,
  disabled,
  title,
}: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      title={title || label}
      aria-label={title || label}
      className={clsx(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-[13px] font-bold transition-colors disabled:pointer-events-none disabled:opacity-35',
        active
          ? 'bg-brand-soft text-brand'
          : danger
            ? 'text-muted hover:bg-clay-soft hover:text-clay'
            : 'text-muted hover:bg-ink/[0.06] hover:text-ink',
      )}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

// ===========================================================================
// Sortable page thumbnail card
// ===========================================================================
function SortablePageCard({
  page,
  index,
  pdfDoc,
  isCurrent,
  onSelect,
}: {
  page: PageState;
  index: number;
  pdfDoc: PdfJsDocument;
  isCurrent: boolean;
  onSelect: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 20 : undefined,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-label={`Page ${index + 1}${isCurrent ? ' (current page)' : ''}`}
      aria-current={isCurrent ? 'true' : undefined}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
      className={clsx(
        'group relative flex shrink-0 cursor-pointer flex-col gap-1.5 rounded-2xl border bg-surface p-1.5 shadow-card transition-[border-color,box-shadow] lg:w-full',
        isCurrent ? 'border-brand ring-2 ring-brand/25' : 'border-line hover:border-ink/20',
        isDragging && 'opacity-60 shadow-lift',
      )}
    >
      <div className="relative flex h-[9.375rem] w-[7.25rem] items-center justify-center overflow-hidden rounded-xl bg-ink/[0.06] lg:w-full">
        <PdfPageThumb pdfDoc={pdfDoc} sourceIndex={page.sourceIndex} rotation={absRotation(page)} />
        <span className="absolute left-1.5 top-1.5 grid h-5 min-w-[1.25rem] place-items-center rounded-md bg-ink/75 px-1 text-[10px] font-extrabold text-canvas">
          {index + 1}
        </span>
        {page.annotations.length > 0 && (
          <span className="absolute bottom-1.5 right-1.5 rounded-md bg-brand px-1.5 py-0.5 text-[9.5px] font-extrabold text-brand-fg">
            {page.annotations.length}
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-1 px-1 pb-0.5 text-[10.5px] font-bold text-muted">
        <span className="truncate">Page {index + 1}</span>
        <GripVertical className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
      </div>
    </div>
  );
}
