/**
 * Coordinate helpers for placing annotations on PDF pages.
 *
 * A PDF page has "display" dimensions that depend on its /Rotate value
 * (rotation is clockwise as seen by the viewer). All preview coordinates are
 * expressed in that displayed box with the origin at the top-left, y pointing
 * down (like the DOM). Annotations are stored in the page's intrinsic,
 * unrotated PDF space (origin bottom-left, y up), so rotating or reordering a
 * page never detaches an annotation from the content it belongs to.
 */

export type Quarter = 0 | 90 | 180 | 270;

/** A point in PDF user space (points, origin bottom-left, y up). */
export interface Point {
  x: number;
  y: number;
}

/** A point in displayed page space (points, origin top-left, y down). */
export interface DisplayPoint {
  dx: number;
  dy: number;
}

export interface DisplayRect {
  /** Fractions of the displayed page box. */
  u: number;
  v: number;
  w: number;
  h: number;
}

export interface PdfRectFractions {
  /** Fractions of the unrotated page box (origin bottom-left). */
  x: number;
  y: number;
  w: number;
  h: number;
}

export function normalizeRotation(deg: number): Quarter {
  const value = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  return value as Quarter;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function displayDimensions(wPt: number, hPt: number, rotation: number): { width: number; height: number } {
  const rot = normalizeRotation(rotation);
  return rot === 90 || rot === 270 ? { width: hPt, height: wPt } : { width: wPt, height: hPt };
}

/** Display space (points, top-left origin) -> PDF user space (points, bottom-left origin). */
export function displayToPdf(dx: number, dy: number, rotation: number, wPt: number, hPt: number): Point {
  switch (normalizeRotation(rotation)) {
    case 90:
      return { x: dy, y: dx };
    case 180:
      return { x: wPt - dx, y: dy };
    case 270:
      return { x: wPt - dy, y: hPt - dx };
    default:
      return { x: dx, y: hPt - dy };
  }
}

/** PDF user space (points, bottom-left origin) -> display space (points, top-left origin). */
export function pdfToDisplay(x: number, y: number, rotation: number, wPt: number, hPt: number): DisplayPoint {
  switch (normalizeRotation(rotation)) {
    case 90:
      return { dx: y, dy: x };
    case 180:
      return { dx: wPt - x, dy: y };
    case 270:
      return { dx: hPt - y, dy: wPt - x };
    default:
      return { dx: x, dy: hPt - y };
  }
}

/**
 * Increment in displayed space -> increment in PDF space. Useful when dragging
 * an annotation (the anchor stays the same kind of point under translation).
 */
export function displayDeltaToPdfDelta(ddx: number, ddy: number, rotation: number): Point {
  switch (normalizeRotation(rotation)) {
    case 90:
      return { x: ddy, y: ddx };
    case 180:
      return { x: -ddx, y: ddy };
    case 270:
      return { x: -ddy, y: -ddx };
    default:
      return { x: ddx, y: -ddy };
  }
}

/** Convert an intrinsic PDF rect (fractions of the page) to displayed-box fractions. */
export function pdfRectToDisplay(
  rect: PdfRectFractions,
  rotation: number,
  wPt: number,
  hPt: number,
): DisplayRect {
  const { width: dw, height: dh } = displayDimensions(wPt, hPt, rotation);
  const a = pdfToDisplay(rect.x * wPt, rect.y * hPt, rotation, wPt, hPt);
  const b = pdfToDisplay((rect.x + rect.w) * wPt, (rect.y + rect.h) * hPt, rotation, wPt, hPt);
  const dx = Math.min(a.dx, b.dx);
  const dy = Math.min(a.dy, b.dy);
  return {
    u: dx / dw,
    v: dy / dh,
    w: Math.abs(b.dx - a.dx) / dw,
    h: Math.abs(b.dy - a.dy) / dh,
  };
}

/** Convert a rectangle drawn in the displayed box (fractions) to intrinsic PDF rect fractions. */
export function displayRectToPdfRect(
  rect: DisplayRect,
  rotation: number,
  wPt: number,
  hPt: number,
): PdfRectFractions {
  const { width: dw, height: dh } = displayDimensions(wPt, hPt, rotation);
  const a = displayToPdf(rect.u * dw, rect.v * dh, rotation, wPt, hPt);
  const b = displayToPdf((rect.u + rect.w) * dw, (rect.v + rect.h) * dh, rotation, wPt, hPt);
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  return {
    x: x0 / wPt,
    y: y0 / hPt,
    w: Math.abs(b.x - a.x) / wPt,
    h: Math.abs(b.y - a.y) / hPt,
  };
}

/** Display-space point (points) -> intrinsic PDF fractions. */
export function displayPointToPdfFractions(
  dx: number,
  dy: number,
  rotation: number,
  wPt: number,
  hPt: number,
): { x: number; y: number } {
  const point = displayToPdf(dx, dy, rotation, wPt, hPt);
  return { x: point.x / wPt, y: point.y / hPt };
}

export interface DisplayPlacement {
  /** CSS pixels relative to the displayed page's top-left corner. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DisplayBoxSize {
  width: number;
  height: number;
}

/** Clamp an intrinsic rect so it stays inside the page. */
export function clampPdfRect(rect: PdfRectFractions): PdfRectFractions {
  const w = Math.min(1, Math.max(0.005, rect.w));
  const h = Math.min(1, Math.max(0.005, rect.h));
  return {
    x: Math.min(1 - w, Math.max(0, rect.x)),
    y: Math.min(1 - h, Math.max(0, rect.y)),
    w,
    h,
  };
}
