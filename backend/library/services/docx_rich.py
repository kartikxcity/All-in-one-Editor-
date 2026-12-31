"""Convert an uploaded .docx into rich, editable HTML for the document editor.

The previous frontend used Mammoth's defaults, which discard direct formatting
(font family/size, colours, highlights, alignment) and leave TipTap with no
schema for images or tables.  Keeping the conversion here, where python-docx
is already available, lets the editor show and round-trip the formatting Word
users actually see.

The output intentionally uses only tags understood by the editor extensions:
headings, paragraphs, lists, inline marks, spans with CSS styles, tables and
base64 ``<img>`` elements.
"""

from __future__ import annotations

import base64
import html
import io
import re
from typing import Any

from docx import Document
from docx.oxml.ns import qn
from docx.table import Table, _Cell
from docx.text.hyperlink import Hyperlink
from docx.text.paragraph import Paragraph
from docx.text.run import Run

_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
_V = "urn:schemas-microsoft-com:vml"
_EMU_PER_PX = 9525

_ALIGNMENTS = {
    0: "",
    1: "center",
    2: "right",
    3: "justify",
    4: "justify",
}

_HIGHLIGHT_COLORS = {
    "YELLOW": "FFFF00",
    "BRIGHT_GREEN": "00FF00",
    "TURQUOISE": "00FFFF",
    "PINK": "FF00FF",
    "BLUE": "0000FF",
    "RED": "FF0000",
    "DARK_BLUE": "000080",
    "TEAL": "008080",
    "GREEN": "008000",
    "VIOLET": "800080",
    "DARK_RED": "800000",
    "DARK_YELLOW": "808000",
    "GRAY": "808080",
    "LIGHT_GRAY": "C0C0C0",
    "BLACK": "000000",
    "WHITE": "FFFFFF",
}


# ---------------------------------------------------------------------------
# Style helpers
# ---------------------------------------------------------------------------
def _style_chain(style) -> list:
    chain: list = []
    seen: set[int] = set()
    while style is not None and id(style) not in seen:
        seen.add(id(style))
        chain.append(style)
        style = getattr(style, "base_style", None)
    return list(reversed(chain))


def _apply_font(fmt: dict[str, Any], font) -> None:
    if font is None:
        return
    try:
        if font.name:
            fmt["font_family"] = str(font.name)
        if font.size is not None:
            fmt["font_size"] = float(font.size.pt)
        if font.bold is not None:
            fmt["bold"] = bool(font.bold)
        if font.italic is not None:
            fmt["italic"] = bool(font.italic)
        if font.underline is not None:
            fmt["underline"] = bool(font.underline)
        if font.strike is not None:
            fmt["strike"] = bool(font.strike)
        if font.superscript:
            fmt["sup"] = True
        elif font.subscript:
            fmt["sub"] = True
        color = font.color
        if color is not None and color.type is not None:
            try:
                rgb = color.rgb
            except Exception:
                rgb = None
            if rgb is not None:
                fmt["color"] = str(rgb).upper()
        highlight = font.highlight_color
    except Exception:
        highlight = None
    if highlight is not None:
        name = getattr(highlight, "name", str(highlight))
        if name in _HIGHLIGHT_COLORS:
            fmt["background"] = _HIGHLIGHT_COLORS[name]


def _run_format(run: Run, paragraph: Paragraph) -> dict[str, Any]:
    fmt: dict[str, Any] = {}
    for style in _style_chain(getattr(paragraph, "style", None)):
        _apply_font(fmt, getattr(style, "font", None))
    run_style = getattr(run, "style", None)
    if run_style is not None and getattr(run_style, "name", "") not in {"Default Paragraph Font", ""}:
        for style in _style_chain(run_style):
            _apply_font(fmt, getattr(style, "font", None))
    font = run.font
    _apply_font(fmt, font)
    # Run shading (background colour applied through the character dialog).
    r_pr = run._r.rPr
    if r_pr is not None:
        shd = r_pr.find(qn("w:shd"))
        if shd is not None:
            fill = shd.get(qn("w:fill"))
            if fill and fill.lower() not in {"auto", "ffffff"}:
                fmt["background"] = fill.upper()
    return fmt


def _style_attr(fmt: dict[str, Any]) -> str:
    parts: list[str] = []
    family = fmt.get("font_family")
    if family:
        safe = str(family).replace("'", "").replace('"', "")
        if safe:
            # Unquoted multi-word families (Times New Roman) are valid CSS.
            parts.append(f"font-family: {safe}")
    size = fmt.get("font_size")
    if size:
        parts.append(f"font-size: {float(size):g}pt")
    color = fmt.get("color")
    if color:
        parts.append(f"color: #{color}")
    background = fmt.get("background")
    if background:
        parts.append(f"background-color: #{background}")
    return "; ".join(parts)


# ---------------------------------------------------------------------------
# Images
# ---------------------------------------------------------------------------
def _image_attrs(rid: str | None, part, width_px: int | None = None, height_px: int | None = None, alt: str = "") -> str:
    if not rid:
        return ""
    try:
        image_part = part.related_parts[rid]
    except (KeyError, AttributeError):
        return ""
    blob = getattr(image_part, "blob", None)
    if not blob:
        return ""
    content_type = getattr(image_part, "content_type", "") or "image/png"
    if not content_type.startswith("image/"):
        return ""
    encoded = base64.b64encode(blob).decode("ascii")
    attrs = [f'src="data:{content_type};base64,{encoded}"', f'alt="{html.escape(alt, quote=True)}"']
    if width_px:
        attrs.append(f'width="{int(width_px)}"')
    if height_px:
        attrs.append(f'height="{int(height_px)}"')
    return "<img " + " ".join(attrs) + ">"


def _drawing_html(element, part) -> str:
    blip = element.find(f".//{{{_A}}}blip")
    if blip is None:
        return ""
    rid = blip.get(f"{{{_R}}}embed") or blip.get(f"{{{_R}}}link")
    extent = element.find(f".//{{{_WP}}}extent")
    width = height = None
    if extent is not None:
        try:
            width = round(int(extent.get("cx") or 0) / _EMU_PER_PX) or None
            height = round(int(extent.get("cy") or 0) / _EMU_PER_PX) or None
        except (TypeError, ValueError):
            width = height = None
    doc_pr = element.find(f".//{{{_WP}}}docPr")
    alt = ""
    if doc_pr is not None:
        alt = doc_pr.get("descr") or doc_pr.get("title") or doc_pr.get("name") or ""
    return _image_attrs(rid, part, width, height, alt)


def _pict_html(element, part) -> str:
    imagedata = element.find(f".//{{{_V}}}imagedata")
    if imagedata is None:
        return ""
    rid = imagedata.get(f"{{{_R}}}id") or imagedata.get(qn("r:id"))
    shape = element.find(f".//{{{_V}}}shape")
    width = height = None
    if shape is not None:
        style = shape.get("style") or ""
        match_w = re.search(r"width:\s*([\d.]+)(pt|px|in)", style)
        match_h = re.search(r"height:\s*([\d.]+)(pt|px|in)", style)
        if match_w:
            width = round(_to_px(float(match_w.group(1)), match_w.group(2)))
        if match_h:
            height = round(_to_px(float(match_h.group(1)), match_h.group(2)))
    return _image_attrs(rid, part, width, height, imagedata.get("alt") or "")


def _to_px(value: float, unit: str) -> float:
    if unit == "pt":
        return value * 96 / 72
    if unit == "in":
        return value * 96
    return value


# ---------------------------------------------------------------------------
# Inline content
# ---------------------------------------------------------------------------
def _escape_text(text: str) -> str:
    escaped = html.escape(text, quote=False)
    escaped = escaped.replace("\t", "&emsp;")
    escaped = escaped.replace("\n", "<br>")
    return escaped


def _wrap_inline(text: str, fmt: dict[str, Any]) -> str:
    markup = text
    if fmt.get("underline"):
        markup = f"<u>{markup}</u>"
    if fmt.get("strike"):
        markup = f"<s>{markup}</s>"
    if fmt.get("sup"):
        markup = f"<sup>{markup}</sup>"
    elif fmt.get("sub"):
        markup = f"<sub>{markup}</sub>"
    if fmt.get("italic"):
        markup = f"<em>{markup}</em>"
    if fmt.get("bold"):
        markup = f"<strong>{markup}</strong>"
    style = _style_attr(fmt)
    if style:
        markup = f'<span style="{html.escape(style, quote=True)}">{markup}</span>'
    return markup


def _run_html(run: Run, paragraph: Paragraph, part) -> str:
    fmt = _run_format(run, paragraph)
    fragments: list[str] = []
    buffer: list[str] = []

    def flush() -> None:
        if not buffer:
            return
        text = "".join(buffer)
        buffer.clear()
        markup = _escape_text(text)
        if markup.strip() or markup:
            fragments.append(_wrap_inline(markup, fmt))

    for child in run._r:
        local = child.tag.rsplit("}", 1)[-1] if isinstance(child.tag, str) else ""
        if local == "t":
            buffer.append(child.text or "")
        elif local == "tab":
            buffer.append("\t")
        elif local in {"br", "cr"}:
            if local == "br" and child.get(qn("w:type")) == "page":
                flush()
                fragments.append("<!--PAGEBREAK-->")
            else:
                buffer.append("\n")
        elif local == "noBreakHyphen":
            buffer.append("-")
        elif local == "drawing":
            flush()
            image = _drawing_html(child, part)
            if image:
                fragments.append(image)
        elif local == "pict":
            flush()
            image = _pict_html(child, part)
            if image:
                fragments.append(image)
    flush()
    return "".join(fragments)


def _paragraph_inner(paragraph: Paragraph, part) -> str:
    pieces: list[str] = []
    try:
        items = list(paragraph.iter_inner_content())
    except Exception:
        items = list(paragraph.runs)
    for item in items:
        if isinstance(item, Run):
            pieces.append(_run_html(item, paragraph, part))
        elif isinstance(item, Hyperlink):
            inner = "".join(_run_html(run, paragraph, part) for run in item.runs)
            url = item.url or item.address or ""
            if url:
                pieces.append(f'<a href="{html.escape(url, quote=True)}">{inner}</a>')
            else:
                pieces.append(inner)
    return "".join(pieces)


# ---------------------------------------------------------------------------
# Block content
# ---------------------------------------------------------------------------
_HEADING_RE = re.compile(r"^heading\s*(\d+)$", re.IGNORECASE)


def _paragraph_alignment(paragraph: Paragraph) -> str:
    align = paragraph.alignment
    if align is None:
        for style in reversed(_style_chain(getattr(paragraph, "style", None))):
            fmt = getattr(style, "paragraph_format", None)
            if fmt is not None and fmt.alignment is not None:
                align = fmt.alignment
                break
    if align is None:
        return ""
    try:
        return _ALIGNMENTS.get(int(align), "")
    except (TypeError, ValueError):
        return ""


def _heading_level(paragraph: Paragraph) -> int:
    name = getattr(getattr(paragraph, "style", None), "name", "") or ""
    match = _HEADING_RE.match(name.strip())
    if match:
        return min(max(int(match.group(1)), 1), 4)
    if name.strip().lower() == "title":
        return 1
    return 0


def _numbering_map(document) -> dict[int, dict[int, str]]:
    mapping: dict[int, dict[int, str]] = {}
    try:
        root = document.part.numbering_part.element
    except Exception:
        return mapping
    abstract: dict[str, dict[int, str]] = {}
    for node in root.findall(qn("w:abstractNum")):
        abstract_id = node.get(qn("w:abstractNumId"))
        if abstract_id is None:
            continue
        levels: dict[int, str] = {}
        for lvl in node.findall(qn("w:lvl")):
            try:
                ilvl = int(lvl.get(qn("w:ilvl")) or 0)
            except ValueError:
                continue
            fmt_el = lvl.find(qn("w:numFmt"))
            levels[ilvl] = (fmt_el.get(qn("w:val")) if fmt_el is not None else "decimal") or "decimal"
        abstract[abstract_id] = levels
    for node in root.findall(qn("w:num")):
        try:
            num_id = int(node.get(qn("w:numId")) or 0)
        except ValueError:
            continue
        abs_el = node.find(qn("w:abstractNumId"))
        if abs_el is None:
            continue
        abs_id = abs_el.get(qn("w:val"))
        if abs_id:
            mapping[num_id] = abstract.get(abs_id, {})
    return mapping


_LIST_STYLE_RE = re.compile(r"^list\s+(bullet|number)(?:\s+(\d+))?$", re.IGNORECASE)


def _list_info(paragraph: Paragraph, numbering: dict[int, dict[int, str]]) -> tuple[str, int] | None:
    name = (getattr(getattr(paragraph, "style", None), "name", "") or "").strip()
    match = _LIST_STYLE_RE.match(name)
    fallback: tuple[str, int] | None = None
    if match:
        kind = "ul" if match.group(1).lower() == "bullet" else "ol"
        level = max(0, int(match.group(2) or 1) - 1)
        fallback = (kind, level)
    p_pr = paragraph._p.pPr
    if p_pr is not None:
        num_pr = p_pr.numPr
        if num_pr is not None:
            num_id_el = num_pr.numId
            if num_id_el is not None:
                try:
                    num_id = int(num_id_el.val)
                except (TypeError, ValueError):
                    num_id = 0
                if num_id in numbering:
                    ilvl_el = num_pr.ilvl
                    try:
                        ilvl = int(ilvl_el.val) if ilvl_el is not None else 0
                    except (TypeError, ValueError):
                        ilvl = 0
                    num_fmt = numbering[num_id].get(ilvl, "bullet" if fallback and fallback[0] == "ul" else "decimal")
                    return ("ul" if num_fmt == "bullet" else "ol", ilvl)
    return fallback


def _list_markup(items: list[tuple[int, str, str]]) -> str:
    def build(index: int, depth: int) -> tuple[str, int]:
        tag = items[index][1]
        parts: list[str] = []
        while index < len(items) and items[index][0] == depth and items[index][1] == tag:
            inner = items[index][2]
            index += 1
            while index < len(items) and items[index][0] > depth:
                nested, index = build(index, items[index][0])
                inner += nested
            parts.append(f"<li>{inner}</li>")
        return f"<{tag}>" + "".join(parts) + f"</{tag}>", index

    chunks: list[str] = []
    position = 0
    while position < len(items):
        chunk, position = build(position, items[position][0])
        chunks.append(chunk)
    return "".join(chunks)


def _row_is_header(row) -> bool:
    tr_pr = row._tr.trPr
    return tr_pr is not None and tr_pr.find(qn("w:tblHeader")) is not None


def _cell_html(cell: _Cell, part, numbering: dict[int, dict[int, str]]) -> str:
    pieces: list[str] = []
    try:
        blocks = list(cell.iter_inner_content())
    except Exception:
        blocks = list(cell.paragraphs)
    for block in blocks:
        if isinstance(block, Paragraph):
            info = _list_info(block, numbering)
            inner = _paragraph_inner(block, part)
            if info:
                pieces.append(_list_markup([(info[1], info[0], inner)]))
            else:
                level = _heading_level(block)
                tag = f"h{level}" if level else "p"
                align = _paragraph_alignment(block)
                style = f' style="text-align: {align}"' if align else ""
                pieces.append(f"<{tag}{style}>{inner}</{tag}>")
        elif isinstance(block, Table):
            pieces.append(_table_html(block, part, numbering))
    return "".join(pieces) or "<p></p>"


def _table_html(table: Table, part, numbering: dict[int, dict[int, str]]) -> str:
    rows_html: list[str] = []
    for row in table.rows:
        header = _row_is_header(row)
        cell_tag = "th" if header else "td"
        cells: list[str] = []
        seen: set[int] = set()
        for cell in row.cells:
            tc_id = id(cell._tc)
            if tc_id in seen:
                continue
            seen.add(tc_id)
            colspan = 1
            tc_pr = cell._tc.tcPr
            if tc_pr is not None:
                grid_span = tc_pr.gridSpan
                if grid_span is not None:
                    try:
                        colspan = max(1, int(grid_span.val))
                    except (TypeError, ValueError):
                        colspan = 1
            span_attr = f' colspan="{colspan}"' if colspan > 1 else ""
            cells.append(f"<{cell_tag}{span_attr}>{_cell_html(cell, part, numbering)}</{cell_tag}>")
        rows_html.append("<tr>" + "".join(cells) + "</tr>")
    if not rows_html:
        rows_html.append("<tr><td><p></p></td></tr>")
    return "<table><tbody>" + "".join(rows_html) + "</tbody></table>"


def docx_to_html(data: bytes) -> str:
    """Return editable HTML that preserves the document's visible formatting."""
    document = Document(io.BytesIO(data))
    part = document.part
    numbering = _numbering_map(document)
    blocks = list(document.iter_inner_content())
    output: list[str] = []
    index = 0
    while index < len(blocks):
        block = blocks[index]
        if isinstance(block, Paragraph):
            info = _list_info(block, numbering)
            if info is not None:
                items: list[tuple[int, str, str]] = []
                while index < len(blocks) and isinstance(blocks[index], Paragraph):
                    current = _list_info(blocks[index], numbering)
                    if current is None:
                        break
                    kind, depth = current
                    items.append((depth, kind, _paragraph_inner(blocks[index], part)))
                    index += 1
                output.append(_list_markup(items))
                continue
            level = _heading_level(block)
            style_name = (getattr(getattr(block, "style", None), "name", "") or "").strip().lower()
            inner_html = _paragraph_inner(block, part)
            if "<!--PAGEBREAK-->" in inner_html:
                parts = inner_html.split("<!--PAGEBREAK-->")
                for p_idx, part_html in enumerate(parts):
                    if part_html.strip():
                        tag = f"h{level}" if level else "p"
                        align = _paragraph_alignment(block)
                        style = f' style="text-align: {align}"' if align else ""
                        output.append(f"<{tag}{style}>{part_html}</{tag}>")
                    if p_idx < len(parts) - 1:
                        output.append('<div data-page-break="true"></div>')
            elif style_name in {"quote", "intense quote"}:
                output.append(f"<blockquote><p>{inner_html}</p></blockquote>")
            else:
                tag = f"h{level}" if level else "p"
                align = _paragraph_alignment(block)
                style = f' style="text-align: {align}"' if align else ""
                output.append(f"<{tag}{style}>{inner_html}</{tag}>")
        elif isinstance(block, Table):
            output.append(_table_html(block, part, numbering))
        index += 1
    return "".join(output) or "<p></p>"
