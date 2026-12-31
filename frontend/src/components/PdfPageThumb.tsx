import { useEffect, useRef, useState } from 'react';
import type { PdfJsDocument } from '../lib/pdfjs';
import { renderPageToCanvas } from '../lib/pdfjs';
import type { Quarter } from '../lib/pdfGeometry';

interface PdfPageThumbProps {
  pdfDoc: PdfJsDocument;
  sourceIndex: number;
  rotation: Quarter;
}

const BOX_W = 116;
const BOX_H = 150;
const QUALITY = 1.6;

/**
 * Lazily renders a small preview of one PDF page. Rendering only starts when
 * the thumbnail scrolls near the viewport, which keeps big PDFs responsive.
 */
export function PdfPageThumb({ pdfDoc, sourceIndex, rotation }: PdfPageThumbProps) {
  const holderRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const element = holderRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '350px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const holder = holderRef.current;
    if (sourceIndex < 0) {
      if (holder) {
        const blank = document.createElement('div');
        const landscape = rotation === 90 || rotation === 270;
        blank.style.width = landscape ? '106px' : '78px';
        blank.style.height = landscape ? '78px' : '110px';
        blank.style.background = '#ffffff';
        blank.style.borderRadius = '4px';
        blank.style.boxShadow = '0 1px 6px rgba(0,0,0,0.18)';
        blank.style.border = '1px solid #e5e7eb';
        holder.replaceChildren(blank);
      }
      return;
    }
    (async () => {
      try {
        const page = await pdfDoc.getPage(sourceIndex + 1);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1, rotation });
        const scale = Math.min((BOX_W * QUALITY) / base.width, (BOX_H * QUALITY) / base.height);
        const rendered = await renderPageToCanvas(page, scale, rotation);
        if (cancelled || !holder) return;
        rendered.style.width = `${base.width * scale / QUALITY}px`;
        rendered.style.height = `${base.height * scale / QUALITY}px`;
        rendered.style.display = 'block';
        rendered.style.borderRadius = '4px';
        rendered.style.boxShadow = '0 1px 6px rgba(0,0,0,0.22)';
        rendered.setAttribute('aria-hidden', 'true');
        holder.replaceChildren(rendered);
      } catch {
        // A cancelled render or a broken page simply leaves the placeholder visible.
      }
    })();
    return () => {
      cancelled = true;
      if (holder) holder.replaceChildren();
    };
  }, [visible, pdfDoc, sourceIndex, rotation]);

  return (
    <div ref={holderRef} className="flex h-[9.375rem] w-[7.25rem] items-center justify-center">
      {!visible && <span className="h-16 w-12 animate-pulse rounded bg-ink/10" aria-hidden="true" />}
    </div>
  );
}
