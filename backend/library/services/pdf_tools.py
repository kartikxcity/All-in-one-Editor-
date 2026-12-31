"""Server-side PDF tools: merge and (optional Ghostscript) target-size compression."""

from __future__ import annotations

import io
import os
import shutil
import subprocess
import tempfile

from django.conf import settings
from pypdf import PdfReader, PdfWriter


class PdfToolError(ValueError):
    """User-facing PDF processing failure."""


class GhostscriptUnavailable(PdfToolError):
    """Raised when PDF compression is requested without Ghostscript installed."""


def _open_reader(data: bytes, name: str) -> PdfReader:
    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:
        raise PdfToolError(f"Could not read PDF: {name}") from exc
    if reader.is_encrypted:
        try:
            result = reader.decrypt("")
        except Exception:
            result = 0
        if not result:
            raise PdfToolError(f"'{name}' is password-protected. Remove the password first.")
    if len(reader.pages) == 0:
        raise PdfToolError(f"'{name}' has no pages.")
    return reader


def merge_pdfs(pdfs: list[tuple[bytes, str]]) -> bytes:
    if len(pdfs) < 2:
        raise PdfToolError("Choose at least two PDFs to merge.")
    if len(pdfs) > 40:
        raise PdfToolError("Please merge 40 PDFs or fewer at a time.")
    writer = PdfWriter()
    for data, name in pdfs:
        reader = _open_reader(data, name)
        for page in reader.pages:
            writer.add_page(page)
    if len(writer.pages) > 5000:
        raise PdfToolError("The merged PDF would exceed 5000 pages.")
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def find_ghostscript() -> str | None:
    candidates = []
    if settings.GHOSTSCRIPT_PATH:
        candidates.append(settings.GHOSTSCRIPT_PATH)
    for name in ("gswin64c", "gswin32c", "gs"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    # Common Windows install locations
    for base in (r"C:\Program Files\gs", r"C:\Program Files (x86)\gs"):
        if os.path.isdir(base):
            try:
                for entry in sorted(os.listdir(base), reverse=True):
                    exe = os.path.join(base, entry, "bin", "gswin64c.exe")
                    if os.path.exists(exe):
                        candidates.append(exe)
            except OSError:
                pass
    for candidate in candidates:
        if candidate and os.path.exists(candidate):
            return candidate
    return None


def compress_pdf(data: bytes, target_bytes: int) -> bytes:
    """Downsample/recompress a PDF with Ghostscript, aiming at target_bytes.

    Tries progressively stronger profiles and keeps the smallest result, which
    is returned even if the target was too aggressive to reach.
    """
    gs = find_ghostscript()
    if not gs:
        raise GhostscriptUnavailable(
            "PDF compression needs Ghostscript (a free, open-source tool). "
            "Install it from ghostscript.com/releases and restart the server, "
            "or set GHOSTSCRIPT_PATH in backend/.env. Image compression works without it."
        )
    profiles = [
        (150, 150, 300, "/ebook"),
        (120, 120, 240, "/screen"),
        (96, 96, 180, "/screen"),
        (72, 72, 140, "/screen"),
        (55, 55, 110, "/screen"),
    ]
    smallest: bytes | None = None
    with tempfile.TemporaryDirectory(prefix="aio-compress-") as tmp:
        source = os.path.join(tmp, "source.pdf")
        with open(source, "wb") as handle:
            handle.write(data)
        for index, (color_res, gray_res, mono_res, preset) in enumerate(profiles):
            output = os.path.join(tmp, f"out-{index}.pdf")
            command = [
                gs,
                "-sDEVICE=pdfwrite",
                "-dCompatibilityLevel=1.5",
                "-dNOPAUSE",
                "-dQUIET",
                "-dBATCH",
                "-dSAFER",
                "-dDetectDuplicateImages=true",
                f"-dPDFSETTINGS={preset}",
                "-dDownsampleColorImages=true",
                "-dDownsampleGrayImages=true",
                "-dDownsampleMonoImages=true",
                "-dColorImageDownsampleType=/Bicubic",
                "-dGrayImageDownsampleType=/Bicubic",
                f"-dColorImageResolution={color_res}",
                f"-dGrayImageResolution={gray_res}",
                f"-dMonoImageResolution={mono_res}",
                f"-sOutputFile={output}",
                source,
            ]
            try:
                proc = subprocess.run(command, capture_output=True, timeout=150, check=False)
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise PdfToolError("Ghostscript failed to run on this PDF.") from exc
            if proc.returncode != 0 or not os.path.exists(output):
                stderr = proc.stderr.decode("utf-8", "ignore")[-400:]
                raise PdfToolError(f"Ghostscript could not compress this PDF. {stderr}".strip())
            with open(output, "rb") as handle:
                result = handle.read()
            if not result:
                raise PdfToolError("Ghostscript produced an empty PDF.")
            if smallest is None or len(result) < len(smallest):
                smallest = result
            if len(result) <= target_bytes:
                return result
    assert smallest is not None
    return smallest
