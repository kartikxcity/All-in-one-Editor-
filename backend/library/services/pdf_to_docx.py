"""Convert a PDF into an editable Word (.docx) document using pypdf + python-docx."""

from __future__ import annotations

import io
import re

from docx import Document
from docx.shared import Inches, Pt
from PIL import Image
from pypdf import PdfReader

_MAX_IMAGE_WIDTH_IN = 6.0


class PdfConvertError(ValueError):
    """Raised when a PDF cannot be converted into a Word document."""


def _clean_text_blocks(raw: str) -> list[str]:
    text = (raw or "").replace("\r\n", "\n").replace("\r", "\n")
    # Split on blank lines into logical paragraphs, collapsing accidental single line wraps
    # within a paragraph while keeping intentional short lines (headings, list items).
    blocks: list[str] = []
    for chunk in re.split(r"\n\s*\n+", text):
        lines = [line.strip() for line in chunk.split("\n") if line.strip()]
        if not lines:
            continue
        blocks.append(" ".join(lines) if len(lines) > 1 and all(len(l) > 45 for l in lines[:-1]) else "\n".join(lines))
    return blocks


def pdf_to_docx(data: bytes, title: str | None = None) -> bytes:
    """Extract pages, paragraphs, and embedded images from a PDF into a .docx file."""
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:
        raise PdfConvertError("This PDF could not be read.") from exc

    if reader.is_encrypted:
        try:
            decrypted = reader.decrypt("")
        except Exception:
            decrypted = 0
        if not decrypted:
            raise PdfConvertError("This PDF is password-protected. Remove the password first.")

    if len(reader.pages) == 0:
        raise PdfConvertError("This PDF has no pages.")

    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(8)
    normal.paragraph_format.line_spacing = 1.15
    if title:
        document.core_properties.title = title
        document.core_properties.author = "All in One Editor"

    total_pages = len(reader.pages)
    for page_index, page in enumerate(reader.pages):
        if page_index > 0:
            document.add_page_break()
        try:
            raw_text = page.extract_text() or ""
        except Exception:
            raw_text = ""

        blocks = _clean_text_blocks(raw_text)
        for block in blocks:
            lines = block.split("\n")
            if len(lines) == 1 and 2 <= len(lines[0]) <= 80 and not lines[0].endswith((".", ",", ";", ":")):
                # Short standalone line at top or distinct block -> keep crisp as Heading 2 if uppercase/title-like
                line = lines[0]
                if line.isupper() or (page_index == 0 and block is blocks[0]):
                    document.add_heading(line, level=1 if page_index == 0 and block is blocks[0] else 2)
                    continue
            para = document.add_paragraph()
            for idx, line in enumerate(lines):
                if idx:
                    para.add_run().add_break()
                para.add_run(line)

        # Extract embedded images from the page when available
        try:
            images = list(getattr(page, "images", []) or [])
        except Exception:
            images = []
        for img_file in images[:12]:
            img_bytes = getattr(img_file, "data", None)
            if not img_bytes:
                continue
            try:
                with Image.open(io.BytesIO(img_bytes)) as pil:
                    pil.load()
                    width_px, height_px = pil.size
                    if width_px < 16 or height_px < 16:
                        continue
                    out_buf = io.BytesIO()
                    if pil.format not in {"PNG", "JPEG", "GIF", "BMP"}:
                        if pil.mode not in {"RGB", "RGBA", "L"}:
                            pil = pil.convert("RGBA" if "A" in pil.getbands() else "RGB")
                        pil.save(out_buf, format="PNG")
                        img_bytes = out_buf.getvalue()
                width_in = min(_MAX_IMAGE_WIDTH_IN, max(1.0, width_px / 96.0))
                p = document.add_paragraph()
                p.add_run().add_picture(io.BytesIO(img_bytes), width=Inches(width_in))
            except Exception:
                continue

        if not blocks and not images and total_pages > 0:
            document.add_paragraph(f"[Page {page_index + 1} contains scanned or vector-only content — try OCR if needed]")

    if not document.paragraphs and not document.tables:
        document.add_paragraph("")

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()
