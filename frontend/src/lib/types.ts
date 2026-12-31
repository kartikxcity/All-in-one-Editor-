export type FileKind = 'doc' | 'text' | 'pdf' | 'image';

export interface StoredFile {
  id: number;
  name: string;
  kind: FileKind;
  extension: string;
  mime_type: string;
  size: number;
  folder: number | null;
  folder_name: string | null;
  position: number;
  is_editable: boolean;
  created_at: string;
  updated_at: string;
}

export interface Folder {
  id: number;
  name: string;
  position: number;
  file_count: number;
  created_at: string;
  updated_at: string;
}

export interface KindStats {
  count: number;
  size: number;
}

export interface WorkspaceStats {
  total_files: number;
  total_size: number;
  last_updated: string | null;
  folders: number;
  by_kind: Record<FileKind, KindStats>;
  storage_backend: 'local' | 'r2' | string;
  max_upload_bytes: number;
  file_link_ttl_seconds: number;
  ghostscript_available: boolean;
}

export interface SignedLink {
  url: string;
  expires_at: string;
  expires_in: number;
  disposition: 'inline' | 'attachment';
  backend: string;
}

export interface AuthState {
  is_owner: boolean;
  authenticated: boolean;
  username: string | null;
  storage_backend: string;
}

export interface ToolResult {
  file: StoredFile;
  download: SignedLink;
}

export interface ExportPdfResult {
  file: StoredFile;
  download: SignedLink;
}

export interface CompressResult extends ToolResult {
  original_size: number;
  new_size: number;
  target_bytes: number;
  reached: boolean;
}

export type PdfTool =
  | 'select'
  | 'highlight'
  | 'ink'
  | 'whiteout'
  | 'rect'
  | 'line'
  | 'arrow';

/**
 * An annotation stored in the page's intrinsic (unrotated) PDF coordinate
 * space, as fractions of the page box with the origin at the bottom-left.
 * Because of this, annotations stay attached to the page content when the
 * page is rotated or reordered.
 */
export interface PdfAnnotation {
  id: string;
  type: 'highlight' | 'text' | 'sign' | 'ink' | 'whiteout' | 'rect' | 'line' | 'stamp' | 'image';
  /** Anchor X (fraction of page width, 0 = left). Bottom-left for highlights/signatures/rects/images, baseline-left for text. */
  x: number;
  /** Anchor Y (fraction of page height, 0 = bottom). */
  y: number;
  /** Width fraction of the unrotated page. */
  w: number;
  /** Height fraction of the unrotated page. */
  h: number;
  /** End point for line / arrow annotations (intrinsic page fractions, origin bottom-left). */
  x2?: number;
  y2?: number;
  /** Arrowhead at (x2, y2) for line annotations. */
  arrow?: boolean;
  /** Counter-clockwise rotation in PDF space (multiple of 90). Keeps text/signatures/stamps upright on rotated pages. */
  rotate?: number;
  color?: string;
  /** Optional fill color for shapes or whiteout. */
  fillColor?: string;
  text?: string;
  /** Font size in PDF points. */
  fontSize?: number;
  /** Wrap width for text, as a fraction of the page length along the text direction. */
  wrap?: number;
  bold?: boolean;
  /** Transparent PNG/JPEG data URL for signatures and placed images. */
  dataUrl?: string;
  /** Image/signature pixel aspect ratio (height / width). */
  aspect?: number;
  /** Freehand ink stroke: points as fractions of the intrinsic (unrotated) page, origin bottom-left. */
  points?: Array<{ x: number; y: number }>;
  /** Stroke width in PDF points (for ink, rect, line). */
  strokeWidth?: number;
}
