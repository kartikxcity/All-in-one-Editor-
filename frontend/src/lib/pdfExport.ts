import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage } from 'pdf-lib';
import type { PdfAnnotation } from './types';
import { normalizeRotation } from './pdfGeometry';

export interface ExportPage {
  /** Zero-based index of the page in the original PDF, or -1 for a blank page. */
  sourceIndex: number;
  /** Absolute rotation (clockwise degrees, 0/90/180/270) the page should have in the output. */
  rotation: number;
  /** Page width in points before rotation. */
  wPt: number;
  /** Page height in points before rotation. */
  hPt: number;
  annotations: PdfAnnotation[];
}

const WIN_ANSI_EXTRA = /[\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]/;
const ASCII_REPLACEMENTS: Array<[RegExp, string]> = [
  [/[\u2018\u2019\u201A\u201B\u2032]/g, "'"],
  [/[\u201C\u201D\u201E\u201F\u2033]/g, '"'],
  [/[\u2013\u2014\u2212]/g, '-'],
  [/\u2026/g, '...'],
  [/\u00A0/g, ' '],
  [/\t/g, '  '],
];

/**
 * pdf-lib's built-in fonts only cover WinAnsi (Latin-1 + common punctuation).
 * Normalise smart punctuation and replace anything unsupported so drawing a
 * text annotation never throws.
 */
export function sanitizePdfText(input: string): string {
  let text = (input || '').replace(/\r\n?/g, '\n');
  for (const [pattern, replacement] of ASCII_REPLACEMENTS) text = text.replace(pattern, replacement);
  let output = '';
  for (const char of text) {
    if (char === '\n') {
      output += char;
      continue;
    }
    const code = char.codePointAt(0) || 0;
    if (code >= 0x20 && code <= 0x7e) output += char;
    else if (code >= 0xa0 && code <= 0xff && code !== 0xad) output += char;
    else if (WIN_ANSI_EXTRA.test(char)) output += char;
    else output += '?';
  }
  return output;
}

function hexToRgb(hex: string | undefined, fallback = '#111827'): ReturnType<typeof rgb> {
  const value = (hex || fallback).replace('#', '').trim();
  const full = value.length === 3 ? value.split('').map((char) => char + char).join('') : value;
  const match = /^([0-9a-fA-F]{6})$/.exec(full);
  if (!match) return rgb(0.067, 0.094, 0.153);
  const number = parseInt(match[1], 16);
  return rgb(((number >> 16) & 255) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255);
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('Image data is invalid.');
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * Rebuild a PDF from the original bytes: pages are copied in the given order,
 * given their final rotation and have their annotations drawn (flattened) on top.
 */
export async function buildPdfFromPages(originalBytes: Uint8Array, pages: ExportPage[]): Promise<Uint8Array> {
  if (!pages.length) throw new Error('Keep at least one page.');

  let source: PDFDocument;
  try {
    source = await PDFDocument.load(originalBytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    throw new Error('This PDF could not be read for saving. It may be encrypted or damaged.');
  }

  const output = await PDFDocument.create();
  const regularFont: PDFFont = await output.embedFont(StandardFonts.Helvetica);
  const boldFont: PDFFont = await output.embedFont(StandardFonts.HelveticaBold);
  const imageCache = new Map<string, PDFImage>();

  const embedDataUrl = async (dataUrl: string): Promise<PDFImage> => {
    const cached = imageCache.get(dataUrl);
    if (cached) return cached;
    const isJpeg = /^data:image\/jpe?g/i.test(dataUrl);
    const bytes = dataUrlToBytes(dataUrl);
    const img = isJpeg ? await output.embedJpg(bytes) : await output.embedPng(bytes);
    imageCache.set(dataUrl, img);
    return img;
  };

  for (const page of pages) {
    let copied;
    if (page.sourceIndex < 0) {
      copied = output.addPage([Math.max(100, page.wPt), Math.max(100, page.hPt)]);
    } else {
      const [cloned] = await output.copyPages(source, [page.sourceIndex]);
      output.addPage(cloned);
      copied = cloned;
    }
    copied.setRotation(degrees(normalizeRotation(page.rotation)));

    for (const annotation of page.annotations) {
      if (annotation.type === 'highlight') {
        const width = Math.max(1, annotation.w * page.wPt);
        const height = Math.max(1, annotation.h * page.hPt);
        copied.drawRectangle({
          x: annotation.x * page.wPt,
          y: annotation.y * page.hPt,
          width,
          height,
          color: hexToRgb(annotation.color, '#facc15'),
          opacity: 0.38,
          borderWidth: 0,
        });
      } else if (annotation.type === 'whiteout') {
        const width = Math.max(2, annotation.w * page.wPt);
        const height = Math.max(2, annotation.h * page.hPt);
        copied.drawRectangle({
          x: annotation.x * page.wPt,
          y: annotation.y * page.hPt,
          width,
          height,
          color: hexToRgb(annotation.fillColor || annotation.color, '#ffffff'),
          opacity: 1,
          borderWidth: 0,
        });
      } else if (annotation.type === 'rect') {
        const width = Math.max(2, annotation.w * page.wPt);
        const height = Math.max(2, annotation.h * page.hPt);
        copied.drawRectangle({
          x: annotation.x * page.wPt,
          y: annotation.y * page.hPt,
          width,
          height,
          borderColor: hexToRgb(annotation.color, '#b91c1c'),
          borderWidth: Math.max(1, annotation.strokeWidth ?? 2),
          ...(annotation.fillColor
            ? { color: hexToRgb(annotation.fillColor), opacity: 0.16 }
            : {}),
        });
      } else if (annotation.type === 'line') {
        const x1 = annotation.x * page.wPt;
        const y1 = annotation.y * page.hPt;
        const x2 = (annotation.x2 ?? annotation.x) * page.wPt;
        const y2 = (annotation.y2 ?? annotation.y) * page.hPt;
        const thickness = Math.max(1, annotation.strokeWidth ?? 2.2);
        const color = hexToRgb(annotation.color, '#b91c1c');
        copied.drawLine({
          start: { x: x1, y: y1 },
          end: { x: x2, y: y2 },
          thickness,
          color,
          opacity: 1,
        });
        if (annotation.arrow) {
          const angle = Math.atan2(y2 - y1, x2 - x1);
          const headLen = Math.max(8, thickness * 4.2);
          const spread = 0.45;
          copied.drawLine({
            start: { x: x2, y: y2 },
            end: { x: x2 - headLen * Math.cos(angle - spread), y: y2 - headLen * Math.sin(angle - spread) },
            thickness,
            color,
          });
          copied.drawLine({
            start: { x: x2, y: y2 },
            end: { x: x2 - headLen * Math.cos(angle + spread), y: y2 - headLen * Math.sin(angle + spread) },
            thickness,
            color,
          });
        }
      } else if (annotation.type === 'ink') {
        const points = annotation.points || [];
        if (!points.length) continue;
        const thickness = Math.max(0.75, annotation.strokeWidth ?? 2.5);
        const color = hexToRgb(annotation.color, '#111827');
        if (points.length === 1) {
          copied.drawCircle({
            x: points[0].x * page.wPt,
            y: points[0].y * page.hPt,
            size: Math.max(1, thickness / 2),
            color,
          });
        } else {
          for (let idx = 0; idx < points.length - 1; idx += 1) {
            const p0 = points[idx];
            const p1 = points[idx + 1];
            copied.drawLine({
              start: { x: p0.x * page.wPt, y: p0.y * page.hPt },
              end: { x: p1.x * page.wPt, y: p1.y * page.hPt },
              thickness,
              color,
              opacity: 1,
            });
          }
        }
      } else if (annotation.type === 'text') {
        const text = sanitizePdfText(annotation.text || '').replace(/\n+$/g, '');
        if (!text.trim()) continue;
        const rotation = normalizeRotation(annotation.rotate ?? 0);
        const textDirectionLength = rotation === 90 || rotation === 270 ? page.hPt : page.wPt;
        const wrap = annotation.wrap && annotation.wrap > 0 ? Math.max(24, annotation.wrap * textDirectionLength) : undefined;
        const size = Math.max(4, annotation.fontSize ?? 14);
        copied.drawText(text, {
          x: annotation.x * page.wPt,
          y: annotation.y * page.hPt,
          size,
          font: annotation.bold ? boldFont : regularFont,
          color: hexToRgb(annotation.color, '#111827'),
          lineHeight: 1.28,
          rotate: degrees(rotation),
          ...(wrap ? { maxWidth: wrap } : {}),
        });
      } else if (annotation.type === 'stamp') {
        const label = sanitizePdfText(annotation.text || 'APPROVED').trim();
        if (!label) continue;
        const rotation = normalizeRotation(annotation.rotate ?? 0);
        const rad = (rotation * Math.PI) / 180;
        const width = Math.max(30, annotation.w * page.wPt);
        const height = Math.max(16, annotation.h * page.hPt);
        const x0 = annotation.x * page.wPt;
        const y0 = annotation.y * page.hPt;
        const strokeColor = hexToRgb(annotation.color, '#047857');
        copied.drawRectangle({
          x: x0,
          y: y0,
          width,
          height,
          borderColor: strokeColor,
          borderWidth: 2,
          color: strokeColor,
          opacity: 0.1,
          borderOpacity: 0.9,
          rotate: degrees(rotation),
        });
        const fontSize = Math.max(9, Math.min(18, height * 0.48));
        const textWidth = boldFont.widthOfTextAtSize(label, fontSize);
        const localX = Math.max(6, (width - textWidth) / 2);
        const localY = Math.max(4, (height - fontSize * 0.72) / 2);
        copied.drawText(label, {
          x: x0 + localX * Math.cos(rad) - localY * Math.sin(rad),
          y: y0 + localX * Math.sin(rad) + localY * Math.cos(rad),
          size: fontSize,
          font: boldFont,
          color: strokeColor,
          rotate: degrees(rotation),
        });
      } else if (annotation.type === 'sign' || annotation.type === 'image') {
        if (!annotation.dataUrl) continue;
        const image = await embedDataUrl(annotation.dataUrl);
        const rotation = normalizeRotation(annotation.rotate ?? 0);
        copied.drawImage(image, {
          x: annotation.x * page.wPt,
          y: annotation.y * page.hPt,
          width: Math.max(2, annotation.w * page.wPt),
          height: Math.max(2, annotation.h * page.hPt),
          rotate: degrees(rotation),
        });
      }
    }
  }

  return output.save();
}
