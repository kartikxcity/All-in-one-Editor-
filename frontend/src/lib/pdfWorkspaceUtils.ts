import {
  clamp01,
  clampPdfRect,
  displayDeltaToPdfDelta,
  normalizeRotation,
  type DisplayPoint,
  type Quarter,
} from './pdfGeometry';
import type { ExportPage } from './pdfExport';
import type { PdfAnnotation, PdfTool } from './types';

export interface PageState {
  /** Stable client-side id (pages can be reordered). */
  id: string;
  /** Zero-based page index in the original PDF bytes, or -1 for an inserted blank page. */
  sourceIndex: number;
  /** Rotation the page had in the original PDF (clockwise, from PDF.js). */
  baseRotation: Quarter;
  /** Extra rotation applied by the user (clockwise degrees). */
  delta: Quarter;
  /** Unrotated page width in points. */
  wPt: number;
  /** Unrotated page height in points. */
  hPt: number;
  annotations: PdfAnnotation[];
}

export type TextTool = PdfTool;

export const HIGHLIGHT_COLORS = ['#facc15', '#86efac', '#93c5fd', '#f9a8d4', '#fdba74'];
export const TEXT_COLORS = ['#111827', '#1d4ed8', '#b91c1c', '#047857', '#7c3aed'];
export const INK_COLORS = ['#111827', '#1d4ed8', '#b91c1c', '#047857', '#d97706'];
export const STAMP_PRESETS = [
  { label: 'APPROVED', color: '#047857' },
  { label: 'CONFIDENTIAL', color: '#b91c1c' },
  { label: 'DRAFT', color: '#1d4ed8' },
  { label: 'REVIEWED', color: '#7c3aed' },
  { label: 'VOID', color: '#4b5563' },
];

export function absRotation(page: PageState): Quarter {
  return normalizeRotation(page.baseRotation + page.delta);
}

export function toExportPage(page: PageState): ExportPage {
  return {
    sourceIndex: page.sourceIndex,
    rotation: absRotation(page),
    wPt: page.wPt,
    hPt: page.hPt,
    annotations: page.annotations,
  };
}

/** Transform a PDF-space direction vector into displayed space (points, y down). */
export function pdfVectorToDisplay(vx: number, vy: number, rotation: number): DisplayPoint {
  switch (normalizeRotation(rotation)) {
    case 90:
      return { dx: vy, dy: vx };
    case 180:
      return { dx: -vx, dy: vy };
    case 270:
      return { dx: -vy, dy: -vx };
    default:
      return { dx: vx, dy: -vy };
  }
}

/**
 * Move an annotation by a displayed-space delta (in points) while keeping it
 * inside the page.
 */
export function moveAnnotation(
  original: PdfAnnotation,
  deltaDisplay: { dx: number; dy: number },
  rotation: number,
  wPt: number,
  hPt: number,
): PdfAnnotation {
  const delta = displayDeltaToPdfDelta(deltaDisplay.dx, deltaDisplay.dy, rotation);
  const dxFrac = delta.x / wPt;
  const dyFrac = delta.y / hPt;

  if (original.type === 'ink' && original.points?.length) {
    let minX = 1;
    let maxX = 0;
    let minY = 1;
    let maxY = 0;
    for (const pt of original.points) {
      minX = Math.min(minX, pt.x);
      maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y);
      maxY = Math.max(maxY, pt.y);
    }
    const clampedDx = Math.min(1 - maxX, Math.max(-minX, dxFrac));
    const clampedDy = Math.min(1 - maxY, Math.max(-minY, dyFrac));
    return {
      ...original,
      x: clamp01(original.x + clampedDx),
      y: clamp01(original.y + clampedDy),
      points: original.points.map((pt) => ({
        x: clamp01(pt.x + clampedDx),
        y: clamp01(pt.y + clampedDy),
      })),
    };
  }

  if (original.type === 'line') {
    const x1 = original.x;
    const y1 = original.y;
    const x2 = original.x2 ?? original.x;
    const y2 = original.y2 ?? original.y;
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    const clampedDx = Math.min(1 - maxX, Math.max(-minX, dxFrac));
    const clampedDy = Math.min(1 - maxY, Math.max(-minY, dyFrac));
    return {
      ...original,
      x: clamp01(x1 + clampedDx),
      y: clamp01(y1 + clampedDy),
      x2: clamp01(x2 + clampedDx),
      y2: clamp01(y2 + clampedDy),
    };
  }

  const moved: PdfAnnotation = {
    ...original,
    x: original.x + dxFrac,
    y: original.y + dyFrac,
  };
  if (moved.type === 'highlight' || moved.type === 'whiteout' || moved.type === 'rect') {
    const clamped = clampPdfRect(moved);
    return { ...moved, x: clamped.x, y: clamped.y, w: clamped.w, h: clamped.h };
  }
  return {
    ...moved,
    x: Math.min(0.98, Math.max(-0.02, moved.x)),
    y: Math.min(0.98, Math.max(0.02, moved.y)),
  };
}
