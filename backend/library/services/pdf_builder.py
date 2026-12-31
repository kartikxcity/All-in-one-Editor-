"""Export rich editor HTML (and Markdown/plain text) to a styled PDF.

Uses ReportLab's paragraph markup so colours, font family/size, bold/italic,
underline/strike, links, alignment, lists, quotes and tables survive. Embedded
base64 pictures (the same ones shown in the document editor) are placed as
real image flowables instead of being dropped or replaced with alt text.
"""

from __future__ import annotations

import base64
import html
import io
import os
import re

import markdown as markdown_lib
from bs4 import BeautifulSoup, NavigableString, Tag
from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, Image as RLImage, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table as RLTable, TableStyle

# ---------------------------------------------------------------------------
# Fonts (DejaVu adds broad Unicode coverage to ReportLab)
# ---------------------------------------------------------------------------
_FONT_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "assets", "fonts")
_FONT_REGULAR = "Helvetica"
_FONT_BOLD = "Helvetica-Bold"
_FONT_ITALIC = "Helvetica-Oblique"
_FONT_BOLD_ITALIC = "Helvetica-BoldOblique"
_FONT_MONO = "Courier"

_font_files = {
    "DejaVuSans": "DejaVuSans.ttf",
    "DejaVuSans-Bold": "DejaVuSans-Bold.ttf",
    "DejaVuSans-Oblique": "DejaVuSans-Oblique.ttf",
    "DejaVuSans-BoldOblique": "DejaVuSans-BoldOblique.ttf",
    "DejaVuSansMono": "DejaVuSansMono.ttf",
}
if all(os.path.exists(os.path.join(_FONT_DIR, fname)) for fname in _font_files.values()):
    for font_name, file_name in _font_files.items():
        pdfmetrics.registerFont(TTFont(font_name, os.path.join(_FONT_DIR, file_name)))
    pdfmetrics.registerFontFamily(
        "DejaVuSans",
        normal="DejaVuSans",
        bold="DejaVuSans-Bold",
        italic="DejaVuSans-Oblique",
        boldItalic="DejaVuSans-BoldOblique",
    )
    _FONT_REGULAR = "DejaVuSans"
    _FONT_BOLD = "DejaVuSans-Bold"
    _FONT_ITALIC = "DejaVuSans-Oblique"
    _FONT_BOLD_ITALIC = "DejaVuSans-BoldOblique"
    _FONT_MONO = "DejaVuSansMono"

_FONT_SANS = {
    (False, False): _FONT_REGULAR,
    (True, False): _FONT_BOLD,
    (False, True): _FONT_ITALIC,
    (True, True): _FONT_BOLD_ITALIC,
}
_FONT_SERIF = {
    (False, False): "Times-Roman",
    (True, False): "Times-Bold",
    (False, True): "Times-Italic",
    (True, True): "Times-BoldItalic",
}
_FONT_MONO_MAP = {key: _FONT_MONO for key in _FONT_SANS}

INK = colors.HexColor("#1c2320")
MUTED = colors.HexColor("#5f6b65")
RULE = colors.HexColor("#d8d4ca")
CODE_BG = colors.HexColor("#f4f2ec")
QUOTE_BG = colors.HexColor("#f7f5ef")

_BASE_BODY = ParagraphStyle(
    "Body",
    fontName=_FONT_REGULAR,
    fontSize=10.5,
    leading=16.5,
    textColor=INK,
    spaceAfter=8,
)
_STYLES = {
    "body": _BASE_BODY,
    "h1": ParagraphStyle("H1", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=22, leading=28, spaceBefore=4, spaceAfter=12),
    "h2": ParagraphStyle("H2", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=16, leading=22, spaceBefore=12, spaceAfter=8),
    "h3": ParagraphStyle("H3", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=13, leading=18, spaceBefore=10, spaceAfter=6),
    "h4": ParagraphStyle("H4", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=11.5, leading=16, spaceBefore=8, spaceAfter=4),
    "quote": ParagraphStyle(
        "Quote",
        parent=_BASE_BODY,
        fontName=_FONT_ITALIC,
        textColor=MUTED,
        leftIndent=14,
        rightIndent=8,
        backColor=QUOTE_BG,
        borderPadding=(8, 8, 8, 8),
        spaceBefore=4,
        spaceAfter=12,
    ),
    "code": ParagraphStyle(
        "Code",
        parent=_BASE_BODY,
        fontName=_FONT_MONO,
        fontSize=8.6,
        leading=12.5,
        textColor=colors.HexColor("#26302c"),
        backColor=CODE_BG,
        borderPadding=(8, 8, 8, 8),
        spaceBefore=4,
        spaceAfter=12,
        leftIndent=2,
        rightIndent=2,
    ),
    "list": ParagraphStyle("List", parent=_BASE_BODY, leftIndent=20, bulletIndent=6, spaceAfter=4),
}
_ALIGN_STYLES: dict[tuple[str, str], ParagraphStyle] = {}
_ALIGNMENTS = {"center": TA_CENTER, "right": TA_RIGHT, "justify": TA_JUSTIFY}


def _aligned(style_key: str, tag: Tag) -> ParagraphStyle:
    style = _css(tag)
    align_raw = (style.get("text-align") or tag.get("data-text-align") or "").strip().lower()
    align_key = align_raw if align_raw in _ALIGNMENTS else ""
    line_height_raw = style.get("line-height", "").strip()
    lh_factor: float | None = None
    if line_height_raw:
        try:
            lh_factor = max(1.0, min(3.0, float(line_height_raw)))
        except ValueError:
            lh_factor = None
    if not align_key and lh_factor is None:
        return _STYLES[style_key]
    cache_key = (style_key, f"{align_key}:{lh_factor or ''}")
    if cache_key not in _ALIGN_STYLES:
        base = _STYLES[style_key]
        kwargs: dict = {}
        if align_key:
            kwargs["alignment"] = _ALIGNMENTS[align_key]
        if lh_factor is not None:
            kwargs["leading"] = round(base.fontSize * lh_factor, 2)
        _ALIGN_STYLES[cache_key] = ParagraphStyle(f"{base.name}-{cache_key[1]}", parent=base, **kwargs)
    return _ALIGN_STYLES[cache_key]


# ---------------------------------------------------------------------------
# CSS helpers
# ---------------------------------------------------------------------------
def _css(node) -> dict[str, str]:
    result: dict[str, str] = {}
    for declaration in (node.get("style") or "").split(";"):
        if ":" not in declaration:
            continue
        key, value = declaration.split(":", 1)
        result[key.strip().lower()] = value.strip()
    return result


def _parse_hex_color(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip().lower()
    if raw in {"transparent", "inherit", "initial", "none", "auto"}:
        return None
    if raw.startswith("#"):
        part = raw[1:]
        if len(part) == 3:
            part = "".join(ch * 2 for ch in part)
        if re.fullmatch(r"[0-9a-f]{6}", part):
            return part.upper()
        return None
    match = re.fullmatch(r"rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+[\d.%]+)?\s*\)", raw)
    if match:
        try:
            return "".join(f"{max(0, min(255, round(float(match.group(i))))):02X}" for i in (1, 2, 3))
        except ValueError:
            return None
    return {
        "black": "000000", "white": "FFFFFF", "red": "FF0000", "green": "008000", "blue": "0000FF",
        "yellow": "FFFF00", "orange": "FFA500", "purple": "800080", "gray": "808080", "grey": "808080",
    }.get(raw)


def _parse_font_size_pt(value: str | None) -> float | None:
    if not value:
        return None
    match = re.match(r"^\s*([\d.]+)\s*(pt|px|em|rem)?\s*$", value.lower())
    if not match:
        return None
    try:
        number = float(match.group(1))
    except ValueError:
        return None
    unit = match.group(2) or "pt"
    if unit == "px":
        return number * 0.75
    if unit in {"em", "rem"}:
        return number * 12.0
    return number


def _family_kind(name: str | None) -> str:
    lowered = (name or "").strip().lower()
    if any(key in lowered for key in ("courier", "consolas", "mono", "menlo", "monaco")):
        return "mono"
    if "sans-serif" in lowered:
        return "sans"
    if any(key in lowered for key in ("georgia", "times", "cambria", "garamond", "palatino", "serif", "book antiqua", "constantia")):
        return "serif"
    return "sans"


# ---------------------------------------------------------------------------
# Inline markup
# ---------------------------------------------------------------------------
def _font_name(state: dict) -> str:
    kind = "mono" if state.get("code") else state.get("family", "sans")
    mapping = {"sans": _FONT_SANS, "serif": _FONT_SERIF, "mono": _FONT_MONO_MAP}.get(kind, _FONT_SANS)
    return mapping[(bool(state.get("bold")), bool(state.get("italic")))]


def _wrap_leaf(text: str, state: dict) -> str:
    attrs = [f'name="{_font_name(state)}"']
    if state.get("size"):
        attrs.append(f'size="{float(state["size"]):g}"')
    if state.get("color"):
        attrs.append(f'color="#{state["color"]}"')
    if state.get("background"):
        attrs.append(f'backColor="#{state["background"]}"')
    markup = f"<font {' '.join(attrs)}>{text}</font>"
    if state.get("underline"):
        markup = f"<u>{markup}</u>"
    if state.get("strike"):
        markup = f"<strike>{markup}</strike>"
    if state.get("sup"):
        markup = f"<super>{markup}</super>"
    if state.get("sub"):
        markup = f"<sub>{markup}</sub>"
    if state.get("link"):
        href = html.escape(str(state["link"]), quote=True)
        markup = f'<link href="{href}">{markup}</link>'
    return markup


def _pdf_inline(node, state: dict | None = None) -> str:
    state = dict(state or {})
    if isinstance(node, NavigableString):
        text = str(node).replace("\xa0", " ")
        if not text:
            return ""
        return _wrap_leaf(html.escape(text, quote=False), state)
    if not isinstance(node, Tag):
        return ""
    name = node.name.lower()
    if name == "br":
        return "<br/>"
    if name == "img":
        return html.escape(node.get("alt") or "", quote=False)
    new_state = dict(state)
    if name in {"strong", "b"}:
        new_state["bold"] = True
    elif name in {"em", "i"}:
        new_state["italic"] = True
    elif name == "u":
        new_state["underline"] = True
    elif name in {"s", "strike", "del"}:
        new_state["strike"] = True
    elif name == "code":
        new_state["code"] = True
        new_state.setdefault("size", 9.0)
    elif name == "mark":
        bg = _parse_hex_color(node.get("data-color"))
        new_state["background"] = bg or new_state.get("background") or "FFF176"
    elif name == "a":
        href = node.get("href") or ""
        if href:
            new_state["link"] = href
            new_state.setdefault("color", "176B5B")
    elif name == "sup":
        new_state["sup"] = True
        new_state["sub"] = False
    elif name == "sub":
        new_state["sub"] = True
        new_state["sup"] = False
    style = _css(node)
    weight = style.get("font-weight", "").lower()
    if weight:
        if weight in {"bold", "bolder"}:
            new_state["bold"] = True
        elif weight.isdigit():
            new_state["bold"] = int(weight) >= 600
        elif weight in {"normal", "lighter"}:
            new_state["bold"] = False
    font_style = style.get("font-style", "").lower()
    if font_style in {"italic", "oblique"}:
        new_state["italic"] = True
    elif font_style == "normal":
        new_state["italic"] = False
    decoration = (style.get("text-decoration") or style.get("text-decoration-line") or "").lower()
    if "underline" in decoration:
        new_state["underline"] = True
    if "line-through" in decoration:
        new_state["strike"] = True
    color = _parse_hex_color(style.get("color"))
    if color:
        new_state["color"] = color
    background = _parse_hex_color(style.get("background-color") or style.get("background"))
    if background:
        new_state["background"] = background
    size = _parse_font_size_pt(style.get("font-size"))
    if size:
        new_state["size"] = size
    family = style.get("font-family")
    if family:
        first = family.split(",")[0].strip().strip("'\"")
        if first:
            new_state["family"] = _family_kind(first)
    return "".join(_pdf_inline(child, new_state) for child in node.children)


# ---------------------------------------------------------------------------
# Pictures
# ---------------------------------------------------------------------------
def _parse_length_px(value: str | None) -> float | None:
    if not value:
        return None
    match = re.match(r"^\s*([\d.]+)\s*(px|pt|in|cm|mm)?\s*$", value.lower())
    if not match:
        return None
    try:
        number = float(match.group(1))
    except ValueError:
        return None
    unit = match.group(2) or "px"
    if unit == "pt":
        return number * 96 / 72
    if unit == "in":
        return number * 96
    if unit == "cm":
        return number * 96 / 2.54
    if unit == "mm":
        return number * 96 / 25.4
    return number


def _pdf_picture(node: Tag, max_width: float, max_height: float, align: str = "left") -> RLImage | None:
    src = (node.get("src") or "").strip()
    match = re.match(r"^data:(image/[\w.+-]+);base64,(.+)$", src, re.IGNORECASE | re.DOTALL)
    if not match:
        return None
    try:
        raw = base64.b64decode(re.sub(r"\s+", "", match.group(2)), validate=False)
    except Exception:
        return None
    if not raw or len(raw) > 40 * 1024 * 1024:
        return None
    try:
        with PILImage.open(io.BytesIO(raw)) as image:
            image.load()
            natural_w, natural_h = image.size
            if image.format not in {"PNG", "JPEG", "GIF", "BMP"}:
                converted = io.BytesIO()
                if image.mode not in {"RGB", "RGBA", "L"}:
                    image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                image.save(converted, format="PNG")
                raw = converted.getvalue()
    except Exception:
        return None
    if natural_w <= 0 or natural_h <= 0:
        return None
    style = _css(node)
    width_px = _parse_length_px(node.get("width")) or _parse_length_px(style.get("width")) or float(natural_w)
    height_px = _parse_length_px(node.get("height")) or _parse_length_px(style.get("height")) or float(natural_h)
    width_pt, height_pt = width_px * 0.75, height_px * 0.75
    scale = min(1.0, max_width / width_pt, max_height / height_pt)
    width_pt *= scale
    height_pt *= scale
    try:
        flowable = RLImage(io.BytesIO(raw), width=width_pt, height=height_pt)
        flowable.hAlign = align.upper() if align in {"center", "right"} else "LEFT"
        return flowable
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Blocks
# ---------------------------------------------------------------------------
def _pdf_lists(tag: Tag, story: list, depth: int = 0) -> None:
    ordered = tag.name.lower() == "ol"
    is_task_list = (tag.get("data-type") or "").lower() == "tasklist"
    number = int(tag.get("start") or 1)
    for li in tag.find_all("li", recursive=False):
        nested: list[Tag] = []
        parts: list[str] = []
        for child in li.children:
            if isinstance(child, Tag) and child.name in {"ul", "ol"}:
                nested.append(child)
            elif isinstance(child, Tag) and child.name == "label":
                continue
            else:
                parts.append(_pdf_inline(child))
        bullet_style = ParagraphStyle(
            f"List-{depth}",
            parent=_STYLES["list"],
            leftIndent=20 + depth * 14,
            bulletIndent=6 + depth * 14,
        )
        if is_task_list or li.get("data-checked") is not None:
            checked = str(li.get("data-checked") or "").lower() == "true"
            bullet = "☑" if checked else "☐"
        else:
            bullet = f"{number}." if ordered else "•"
        story.append(Paragraph("".join(parts) or "&nbsp;", bullet_style, bulletText=bullet))
        number += 1
        for sub in nested:
            _pdf_lists(sub, story, depth + 1)


_CONTENT_WIDTH = A4[0] - 40 * mm
_MAX_IMAGE_HEIGHT = A4[1] - 80 * mm

_CALLOUT_STYLES = {
    "note": ("#eef6f3", "#176b5b"),
    "tip": ("#f2f7ec", "#2f6f2d"),
    "warning": ("#fdf4e7", "#9a5b13"),
}


def _pdf_table(node: Tag) -> RLTable | None:
    rows = node.find_all("tr")
    parsed: list[list[tuple[Tag, int]]] = []
    max_cols = 0
    for row in rows:
        cells = row.find_all(["th", "td"], recursive=False)
        if not cells:
            cells = [c for c in row.find_all(["th", "td"]) if c.find_parent("table") is node]
        row_items: list[tuple[Tag, int]] = []
        col_count = 0
        for cell in cells:
            try:
                span = max(1, int(cell.get("colspan") or 1))
            except (TypeError, ValueError):
                span = 1
            row_items.append((cell, span))
            col_count += span
        if row_items:
            parsed.append(row_items)
            max_cols = max(max_cols, col_count)
    if not parsed or max_cols == 0:
        return None
    cell_style = ParagraphStyle("TableCell", parent=_BASE_BODY, fontSize=9.5, leading=13.5, spaceAfter=0)
    header_cell_style = ParagraphStyle("TableHeaderCell", parent=cell_style, fontName=_FONT_BOLD)

    data: list[list] = []
    style_cmds: list[tuple] = [
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#d8d2c6")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
    ]
    header_rows = 0
    for r_idx, row_items in enumerate(parsed):
        row_cells: list = []
        c_idx = 0
        all_th = all(cell.name.lower() == "th" for cell, _ in row_items)
        if all_th and r_idx == header_rows:
            header_rows += 1
        for cell_tag, span in row_items:
            is_th = cell_tag.name.lower() == "th"
            markup = _pdf_inline(cell_tag, {"bold": is_th}).strip() or "&nbsp;"
            row_cells.append(Paragraph(markup, header_cell_style if is_th else cell_style))
            if span > 1 and c_idx + span <= max_cols:
                style_cmds.append(("SPAN", (c_idx, r_idx), (c_idx + span - 1, r_idx)))
                for _ in range(span - 1):
                    row_cells.append("")
            if is_th:
                style_cmds.append(("BACKGROUND", (c_idx, r_idx), (min(max_cols - 1, c_idx + span - 1), r_idx), colors.HexColor("#f2f4f3")))
            c_idx += span
        while len(row_cells) < max_cols:
            row_cells.append("")
        data.append(row_cells[:max_cols])

    col_width = _CONTENT_WIDTH / max_cols
    tbl = RLTable(data, colWidths=[col_width] * max_cols, repeatRows=header_rows if header_rows < len(data) else 0)
    tbl.setStyle(TableStyle(style_cmds))
    return tbl


def _pdf_blocks(container, story: list) -> None:
    for node in container.children:
        if isinstance(node, NavigableString):
            text = str(node).strip()
            if text:
                story.append(Paragraph(_pdf_inline(NavigableString(text)), _STYLES["body"]))
            continue
        if not isinstance(node, Tag):
            continue
        name = node.name.lower()
        if name in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            key = f"h{min(int(name[1]), 4)}"
            markup = _pdf_inline(node, {"bold": True})
            story.append(Paragraph(markup or "&nbsp;", _aligned(key, node)))
        elif name == "p":
            images = [child for child in node.children if isinstance(child, Tag) and child.name.lower() == "img"]
            if images:
                markup_parts = []
                for child in node.children:
                    if isinstance(child, Tag) and child.name.lower() == "img":
                        continue
                    markup_parts.append(_pdf_inline(child))
                markup = "".join(markup_parts)
                if markup.strip():
                    story.append(Paragraph(markup, _aligned("body", node)))
                style = _css(node)
                align = (style.get("text-align") or node.get("data-text-align") or "left").lower()
                for image in images:
                    flowable = _pdf_picture(image, _CONTENT_WIDTH, _MAX_IMAGE_HEIGHT, align)
                    if flowable is not None:
                        story.append(flowable)
                        story.append(Spacer(1, 6))
                    elif image.get("alt"):
                        story.append(Paragraph(html.escape(image.get("alt") or "", quote=False), _STYLES["body"]))
                continue
            markup = _pdf_inline(node)
            if not markup.strip():
                story.append(Spacer(1, 7))
            else:
                story.append(Paragraph(markup, _aligned("body", node)))
        elif name in {"ul", "ol"}:
            _pdf_lists(node, story)
        elif name == "blockquote":
            markup = "".join(_pdf_inline(child, {"italic": True}) for child in node.children)
            story.append(Paragraph(markup or "&nbsp;", _STYLES["quote"]))
        elif name == "pre":
            code = node.get_text().replace("\r\n", "\n").rstrip("\n")
            lines = []
            for line in code.split("\n") or [""]:
                stripped = line.lstrip(" ")
                indent = len(line) - len(stripped)
                lines.append("&nbsp;" * indent + html.escape(stripped, quote=False))
            story.append(Paragraph("<br/>".join(lines) if lines else "&nbsp;", _STYLES["code"]))
        elif name == "hr":
            if node.get("data-page-break") == "true" or "page-break" in (node.get("class") or []):
                story.append(PageBreak())
            else:
                story.append(HRFlowable(width="100%", thickness=0.6, color=RULE, spaceBefore=6, spaceAfter=12))
        elif name in {"div", "section", "article", "main", "body", "html", "figure"}:
            if node.get("data-page-break") == "true" or "page-break" in (node.get("class") or []):
                story.append(PageBreak())
            elif node.get("data-callout"):
                kind = str(node.get("data-callout") or "note").lower()
                bg_hex, accent_hex = _CALLOUT_STYLES.get(kind, _CALLOUT_STYLES["note"])
                callout_style = ParagraphStyle(
                    f"Callout-{kind}",
                    parent=_BASE_BODY,
                    backColor=colors.HexColor(bg_hex),
                    borderColor=colors.HexColor(accent_hex),
                    borderWidth=0.75,
                    borderPadding=(8, 10, 8, 10),
                    leftIndent=6,
                    rightIndent=6,
                    spaceBefore=4,
                    spaceAfter=10,
                )
                markup = _pdf_inline(node)
                if markup.strip():
                    story.append(Paragraph(markup, callout_style))
            else:
                _pdf_blocks(node, story)
        elif name == "figcaption":
            markup = _pdf_inline(node, {"italic": True, "size": 9.5})
            if markup.strip():
                story.append(Paragraph(markup, _STYLES["body"]))
        elif name == "table":
            tbl = _pdf_table(node)
            if tbl is not None:
                story.append(tbl)
                story.append(Spacer(1, 8))
        elif name == "img":
            flowable = _pdf_picture(node, _CONTENT_WIDTH, _MAX_IMAGE_HEIGHT)
            if flowable is not None:
                story.append(flowable)
                story.append(Spacer(1, 6))
            elif node.get("alt"):
                story.append(Paragraph(_pdf_inline(node), _STYLES["body"]))
        else:
            markup = _pdf_inline(node)
            if markup.strip():
                story.append(Paragraph(markup, _STYLES["body"]))


def html_to_pdf(html_content: str, title: str | None = None) -> bytes:
    soup = BeautifulSoup(html_content or "", "html.parser")
    story: list = []
    _pdf_blocks(soup, story)
    if not story:
        story.append(Paragraph("&nbsp;", _STYLES["body"]))
    buffer = io.BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=20 * mm,
        rightMargin=20 * mm,
        topMargin=20 * mm,
        bottomMargin=20 * mm,
        title=title or "Document",
        author="All in One Editor",
    )
    document.build(story)
    return buffer.getvalue()


def markdown_to_html(text: str) -> str:
    return markdown_lib.markdown(
        text or "",
        extensions=["extra", "sane_lists", "nl2br", "tables", "fenced_code"],
        output_format="html",
    )


def markdown_to_pdf(text: str, title: str | None = None) -> bytes:
    return html_to_pdf(markdown_to_html(text), title=title)


def text_to_pdf(text: str, title: str | None = None) -> bytes:
    lines = (text or "").replace("\r\n", "\n").split("\n")
    blocks: list[str] = []
    current: list[str] = []
    for line in lines:
        if line.strip() == "":
            if current:
                blocks.append("<br/>".join(html.escape(part, quote=False) for part in current))
                current = []
        else:
            stripped = line.lstrip(" ")
            indent = len(line) - len(stripped)
            current.append("&nbsp;" * indent + html.escape(stripped, quote=False))
    if current:
        blocks.append("<br/>".join(current))
    html_content = "".join(f"<p>{block}</p>" for block in blocks) or "<p></p>"
    return html_to_pdf(html_content, title=title)
