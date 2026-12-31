"""Image compression (target size) and images -> PDF conversion."""

from __future__ import annotations

import io

from PIL import Image, ImageOps
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as pdf_canvas


class ImageToolError(ValueError):
    """User-facing failure while processing an image."""


def _flatten_on_white(image: Image.Image) -> Image.Image:
    image = ImageOps.exif_transpose(image)
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.getchannel("A"))
        return background
    return image.convert("RGB")


def _encode_jpeg(image: Image.Image, quality: int) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality, optimize=True, progressive=True)
    return buffer.getvalue()


def compress_image(data: bytes, filename: str, target_bytes: int) -> tuple[bytes, str]:
    """Return (jpeg_bytes, suggested_filename).

    Searches downscaling steps and binary-searches JPEG quality for the highest
    quality that fits the target. Very aggressive targets return the smallest
    result the encoder can produce.
    """
    if target_bytes <= 0:
        raise ImageToolError("Target size must be greater than zero.")
    try:
        source = Image.open(io.BytesIO(data))
        source.load()
        base = _flatten_on_white(source)
    except Exception as exc:  # Pillow raises many exception types
        raise ImageToolError("This image could not be opened.") from exc

    width, height = base.size
    if width < 1 or height < 1:
        raise ImageToolError("This image has no pixels.")

    best_smallest: bytes | None = None
    scales = [1.0, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42, 0.35, 0.28, 0.22, 0.16, 0.12]
    for scale in scales:
        new_size = (max(1, int(width * scale)), max(1, int(height * scale)))
        resized = base if scale == 1.0 else base.resize(new_size, Image.Resampling.LANCZOS)
        low, high = 10, 92
        best_for_scale: bytes | None = None
        while low <= high:
            mid = (low + high) // 2
            candidate = _encode_jpeg(resized, mid)
            if best_smallest is None or len(candidate) < len(best_smallest):
                best_smallest = candidate
            if len(candidate) <= target_bytes:
                best_for_scale = candidate
                low = mid + 1
            else:
                high = mid - 1
        if best_for_scale is not None:
            stem = filename.rsplit(".", 1)[0] if "." in filename else filename
            return best_for_scale, f"{stem}-compressed.jpg"

    assert best_smallest is not None
    stem = filename.rsplit(".", 1)[0] if "." in filename else filename
    return best_smallest, f"{stem}-compressed.jpg"


def images_to_pdf(images: list[tuple[bytes, str]], page_size: str = "fit") -> bytes:
    """Combine images into a PDF, one image per page, preserving aspect ratio."""
    if not images:
        raise ImageToolError("Choose at least one image.")
    if len(images) > 80:
        raise ImageToolError("Please combine 80 images or fewer at a time.")

    buffer = io.BytesIO()
    pdf = pdf_canvas.Canvas(buffer, pagesize=A4)
    pdf.setTitle("Images")
    pdf.setAuthor("All in One Editor")

    prepared: list[tuple[io.BytesIO, int, int]] = []
    for data, name in images:
        try:
            source = Image.open(io.BytesIO(data))
            source.load()
            rgb = _flatten_on_white(source)
        except Exception as exc:
            raise ImageToolError(f"Could not read image: {name}") from exc
        jpeg = io.BytesIO()
        rgb.save(jpeg, format="JPEG", quality=93, optimize=True)
        jpeg.seek(0)
        prepared.append((jpeg, rgb.width, rgb.height))

    for jpeg, width, height in prepared:
        if page_size == "a4":
            page_w, page_h = (landscape(A4) if width > height else A4)
            margin = 24
            available_w = page_w - margin * 2
            available_h = page_h - margin * 2
            ratio = min(available_w / width, available_h / height)
            draw_w, draw_h = width * ratio, height * ratio
            x = (page_w - draw_w) / 2
            y = (page_h - draw_h) / 2
            pdf.setPageSize((page_w, page_h))
        else:
            # Page matches image aspect ratio and fits inside an A4-ish area.
            ratio = min(842 / width, 842 / height)
            ratio = min(ratio, 1.0) if max(width, height) < 842 else ratio
            page_w, page_h = max(1.0, width * ratio), max(1.0, height * ratio)
            draw_w, draw_h, x, y = page_w, page_h, 0.0, 0.0
            pdf.setPageSize((page_w, page_h))
        pdf.drawImage(ImageReader(jpeg), x, y, width=draw_w, height=draw_h)
        pdf.showPage()

    pdf.save()
    return buffer.getvalue()
