"""Build real .docx files from the document editor's rich HTML.

Compared with the original converter this version keeps what users format in
the editor: font family/size, text colour, highlight/background, alignment,
superscript/subscript, tables (including header rows), and embedded pictures
(including inline base64 images inserted or replaced from the toolbar).
"""

from __future__ import annotations

import base64
import io
import re

from bs4 import BeautifulSoup, NavigableString, Tag
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from PIL import Image

_MAX_PICTURE_WIDTH_PX = 6.5 * 96  # 6.5in of usable page width at 96dpi
_MAX_PICTURE_HEIGHT_PX = 8.8 * 96
_ALIGNMENTS = {
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}


# ---------------------------------------------------------------------------
# Inline CSS helpers
# ---------------------------------------------------------------------------
def _css(node) -> dict[str, str]:
    result: dict[str, str] = {}
    for declaration in (node.get("style") or "").split(";"):
        if ":" not in declaration:
            continue
        key, value = declaration.split(":", 1)
        result[key.strip().lower()] = value.strip()
    return result


def _parse_color(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip().lower()
    if raw in {"transparent", "inherit", "initial", "none", "auto"}:
        return None
    if raw.startswith("#"):
        hex_part = raw[1:]
        if len(hex_part) == 3:
            hex_part = "".join(ch * 2 for ch in hex_part)
        if re.fullmatch(r"[0-9a-f]{6}", hex_part):
            return hex_part.upper()
        return None
    match = re.fullmatch(r"rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+[\d.%]+)?\s*\)", raw)
    if match:
        try:
            rgb = [max(0, min(255, round(float(match.group(i))))) for i in (1, 2, 3)]
            return "".join(f"{value:02X}" for value in rgb)
        except ValueError:
            return None
    named = {
        "black": "000000", "white": "FFFFFF", "red": "FF0000", "green": "008000",
        "blue": "0000FF", "yellow": "FFFF00", "orange": "FFA500", "purple": "800080",
        "gray": "808080", "grey": "808080", "pink": "FFC0CB", "cyan": "00FFFF",
        "magenta": "FF00FF", "lime": "00FF00", "navy": "000080", "teal": "008080",
        "maroon": "800000", "olive": "808000", "silver": "C0C0C0",
    }
    return named.get(raw)


def _parse_length_pt(value: str | None) -> float | None:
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


def _apply_css(node: Tag, fmt: dict) -> None:
    style = _css(node)
    if not style:
        return
    weight = style.get("font-weight", "").lower()
    if weight:
        if weight in {"bold", "bolder"}:
            fmt["bold"] = True
        elif weight.isdigit():
            fmt["bold"] = int(weight) >= 600
        elif weight in {"normal", "lighter"}:
            fmt["bold"] = False
    font_style = style.get("font-style", "").lower()
    if font_style:
        if font_style in {"italic", "oblique"}:
            fmt["italic"] = True
        elif font_style == "normal":
            fmt["italic"] = False
    decoration = (style.get("text-decoration") or style.get("text-decoration-line") or "").lower()
    if decoration:
        if "underline" in decoration:
            fmt["underline"] = True
        elif decoration == "none":
            fmt["underline"] = False
        if "line-through" in decoration:
            fmt["strike"] = True
    color = _parse_color(style.get("color"))
    if color:
        fmt["color"] = color
    background = _parse_color(style.get("background-color") or style.get("background"))
    if background:
        fmt["background"] = background
    family = style.get("font-family")
    if family:
        first = family.split(",")[0].strip().strip("'\"")
        if first:
            fmt["font_family"] = first
    size = _parse_length_pt(style.get("font-size"))
    if size:
        fmt["font_size"] = size


# ---------------------------------------------------------------------------
# Run formatting
# ---------------------------------------------------------------------------
def _set_run_font(run, name: str) -> None:
    run.font.name = name
    r_pr = run._element.get_or_add_rPr()
    r_fonts = r_pr.find(qn("w:rFonts"))
    if r_fonts is None:
        r_fonts = OxmlElement("w:rFonts")
        r_pr.append(r_fonts)
    r_fonts.set(qn("w:ascii"), name)
    r_fonts.set(qn("w:hAnsi"), name)
    r_fonts.set(qn("w:cs"), name)


def _shade_run(run, fill: str) -> None:
    r_pr = run._element.get_or_add_rPr()
    existing = r_pr.find(qn("w:shd"))
    if existing is not None:
        r_pr.remove(existing)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    r_pr.append(shd)


def _apply_run_format(run, fmt: dict) -> None:
    if "bold" in fmt:
        run.bold = bool(fmt["bold"])
    if "italic" in fmt:
        run.italic = bool(fmt["italic"])
    if "underline" in fmt:
        run.underline = bool(fmt["underline"])
    if fmt.get("strike"):
        run.font.strike = True
    if fmt.get("code"):
        _set_run_font(run, "Consolas")
        run.font.size = Pt(9.5)
    if fmt.get("font_family"):
        _set_run_font(run, str(fmt["font_family"]))
    if fmt.get("font_size"):
        run.font.size = Pt(float(fmt["font_size"]))
    hex_color = fmt.get("color")
    if hex_color and re.fullmatch(r"[0-9A-Fa-f]{6}", hex_color):
        run.font.color.rgb = RGBColor.from_string(hex_color.upper())
    background = fmt.get("background")
    if background and re.fullmatch(r"[0-9A-Fa-f]{6}", background):
        _shade_run(run, background.upper())
    if fmt.get("link"):
        if "underline" not in fmt:
            run.underline = True
        if not hex_color:
            run.font.color.rgb = RGBColor(0x17, 0x6B, 0x5B)
    if fmt.get("sup"):
        run.font.superscript = True
    if fmt.get("sub"):
        run.font.subscript = True


# ---------------------------------------------------------------------------
# Pictures
# ---------------------------------------------------------------------------
def _docx_picture(paragraph, node: Tag) -> None:
    src = (node.get("src") or "").strip()
    match = re.match(r"^data:(image/[\w.+-]+);base64,(.+)$", src, re.IGNORECASE | re.DOTALL)
    alt = node.get("alt") or ""
    if not match:
        if alt:
            run = paragraph.add_run(alt)
            _apply_run_format(run, {"italic": True})
        return
    try:
        raw = base64.b64decode(re.sub(r"\s+", "", match.group(2)), validate=False)
    except Exception:
        return
    if not raw or len(raw) > 40 * 1024 * 1024:
        return
    try:
        with Image.open(io.BytesIO(raw)) as image:
            image.load()
            natural_w, natural_h = image.size
            image_format = image.format
            if image_format not in {"PNG", "JPEG", "GIF", "BMP"}:
                converted = io.BytesIO()
                if image.mode not in {"RGB", "RGBA", "L"}:
                    image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                image.save(converted, format="PNG")
                raw = converted.getvalue()
    except Exception:
        return
    if natural_w <= 0 or natural_h <= 0:
        return
    style = _css(node)
    width = _parse_length_px(node.get("width")) or _parse_length_px(style.get("width"))
    height = _parse_length_px(node.get("height")) or _parse_length_px(style.get("height"))
    if width and not height:
        height = width * natural_h / natural_w
    elif height and not width:
        width = height * natural_w / natural_h
    elif not width and not height:
        width, height = float(natural_w), float(natural_h)
    if width and height:
        scale = min(1.0, _MAX_PICTURE_WIDTH_PX / width, _MAX_PICTURE_HEIGHT_PX / height)
        width *= scale
        height *= scale
    try:
        run = paragraph.add_run()
        shape = run.add_picture(io.BytesIO(raw), width=Inches(width / 96))
        try:
            shape._inline.docPr.set("descr", alt)
        except Exception:
            pass
    except Exception:
        if alt:
            paragraph.add_run(alt)


# ---------------------------------------------------------------------------
# Blocks and inline markup
# ---------------------------------------------------------------------------
def _shade_paragraph(paragraph, fill: str) -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    p_pr.append(shd)


def _bottom_border(paragraph, color: str = "D8D4CA") -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    borders = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), color)
    borders.append(bottom)
    p_pr.append(borders)


def _apply_alignment(paragraph, node: Tag) -> None:
    style = _css(node)
    align = (style.get("text-align") or node.get("data-text-align") or "").strip().lower()
    if align in _ALIGNMENTS:
        paragraph.alignment = _ALIGNMENTS[align]
    line_height = style.get("line-height", "").strip()
    if line_height:
        try:
            factor = max(1.0, min(3.0, float(line_height)))
            paragraph.paragraph_format.line_spacing = factor
        except ValueError:
            pass


def _left_border(paragraph, color: str = "176B5B") -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    borders = p_pr.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        p_pr.append(borders)
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "18")
    left.set(qn("w:space"), "8")
    left.set(qn("w:color"), color)
    borders.append(left)


def _style_names(root) -> set[str]:
    try:
        return {style.name for style in root.styles}
    except Exception:
        return set()


def _docx_paragraph(target, root, style: str | None = None):
    if style:
        if style in _style_names(root):
            try:
                return target.add_paragraph(style=style)
            except KeyError:
                pass
    return target.add_paragraph()


def _docx_inline(paragraph, node, fmt: dict | None = None) -> None:
    fmt = dict(fmt or {})
    if isinstance(node, NavigableString):
        text = str(node).replace("\xa0", " ")
        if not text:
            return
        run = paragraph.add_run(text)
        _apply_run_format(run, fmt)
        return
    if not isinstance(node, Tag):
        return
    name = node.name.lower()
    if name == "br":
        paragraph.add_run().add_break()
        return
    if name == "img":
        _docx_picture(paragraph, node)
        return
    new_fmt = dict(fmt)
    if name in {"strong", "b"}:
        new_fmt["bold"] = True
    elif name in {"em", "i"}:
        new_fmt["italic"] = True
    elif name == "u":
        new_fmt["underline"] = True
    elif name in {"s", "strike", "del"}:
        new_fmt["strike"] = True
    elif name == "code":
        new_fmt["code"] = True
    elif name == "a":
        new_fmt["link"] = True
    elif name == "mark":
        bg = _parse_color(node.get("data-color"))
        new_fmt["background"] = bg or new_fmt.get("background") or "FFF176"
    elif name == "sup":
        new_fmt["sup"] = True
        new_fmt["sub"] = False
    elif name == "sub":
        new_fmt["sub"] = True
        new_fmt["sup"] = False
    _apply_css(node, new_fmt)
    if name == "code":
        # Explicit CSS on inline code should win over the default code look.
        style = _css(node)
        if "font-family" in style:
            new_fmt.pop("code", None)
    for child in node.children:
        _docx_inline(paragraph, child, new_fmt)


def _docx_list(root, target, list_tag: Tag, depth: int = 0) -> None:
    ordered = list_tag.name.lower() == "ol"
    is_task_list = (list_tag.get("data-type") or "").lower() == "tasklist"
    bullet_styles = ["List Bullet", "List Bullet 2", "List Bullet 3"]
    number_styles = ["List Number", "List Number 2", "List Number 3"]
    style = None if is_task_list else (number_styles if ordered else bullet_styles)[min(depth, 2)]
    for li in list_tag.find_all("li", recursive=False):
        paragraph = _docx_paragraph(target, root, style)
        if is_task_list or li.get("data-checked") is not None:
            checked = str(li.get("data-checked") or "").lower() == "true"
            if depth > 0:
                paragraph.paragraph_format.left_indent = Inches(0.25 * depth)
            paragraph.add_run("☑ " if checked else "☐ ")
        nested: list[Tag] = []
        for child in li.children:
            if isinstance(child, Tag) and child.name in {"ul", "ol"}:
                nested.append(child)
            elif isinstance(child, Tag) and child.name == "label":
                continue
            else:
                _docx_inline(paragraph, child)
        for sub in nested:
            _docx_list(root, target, sub, depth + 1)


def _shade_cell(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    existing = tc_pr.find(qn("w:shd"))
    if existing is not None:
        tc_pr.remove(existing)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def _docx_table(root, target, node: Tag) -> None:
    rows = node.find_all("tr")
    parsed: list[list[tuple[Tag, int]]] = []
    columns = 0
    for row in rows:
        cells = row.find_all(["th", "td"], recursive=False)
        if not cells:
            cells = [c for c in row.find_all(["th", "td"]) if c.find_parent("table") is node]
        items: list[tuple[Tag, int]] = []
        total = 0
        for cell_node in cells:
            try:
                span = max(1, int(cell_node.get("colspan") or 1))
            except (TypeError, ValueError):
                span = 1
            items.append((cell_node, span))
            total += span
        if items:
            parsed.append(items)
            columns = max(columns, total)
    if not parsed or columns == 0:
        return
    if columns > 63:  # safer to flatten absurd tables than fail the whole save
        for items in parsed:
            paragraph = _docx_paragraph(root, target)
            for index, (cell_node, _span) in enumerate(items):
                if index:
                    paragraph.add_run("  |  ")
                _docx_inline(paragraph, cell_node)
        return
    table = target.add_table(rows=len(parsed), cols=columns)
    try:
        if "Table Grid" in _style_names(root):
            table.style = "Table Grid"
    except Exception:
        pass
    for row_index, items in enumerate(parsed):
        column = 0
        for cell_node, span in items:
            if column >= columns:
                break
            end = min(column + span, columns)
            cell = table.cell(row_index, column)
            if end - 1 > column:
                try:
                    cell = cell.merge(table.cell(row_index, end - 1))
                except Exception:
                    pass
            initial = cell.paragraphs[0]
            _docx_blocks(root, cell, cell_node)
            if len(cell.paragraphs) > 1 and not initial.text and initial._p.getparent() is not None:
                initial._p.getparent().remove(initial._p)
            if cell_node.name.lower() == "th":
                for paragraph in cell.paragraphs:
                    for run in paragraph.runs:
                        if run.bold is None:
                            run.bold = True
                _shade_cell(cell, "F2F4F3")
            column = end
    if parsed and parsed[0] and all(cell.name.lower() == "th" for cell, _ in parsed[0]):
        tr_pr = table.rows[0]._tr.get_or_add_trPr()
        if tr_pr.find(qn("w:tblHeader")) is None:
            tr_pr.append(OxmlElement("w:tblHeader"))


def _docx_blocks(root, target, container) -> None:
    for node in container.children:
        if isinstance(node, NavigableString):
            if str(node).strip():
                paragraph = _docx_paragraph(target, root)
                paragraph.add_run(str(node).strip())
            continue
        if not isinstance(node, Tag):
            continue
        name = node.name.lower()
        if name in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            level = min(int(name[1]), 4)
            paragraph = _docx_paragraph(target, root, f"Heading {level}")
            _apply_alignment(paragraph, node)
            _docx_inline(paragraph, node)
        elif name == "p":
            paragraph = _docx_paragraph(target, root)
            _apply_alignment(paragraph, node)
            _docx_inline(paragraph, node)
        elif name in {"ul", "ol"}:
            _docx_list(root, target, node)
        elif name == "blockquote":
            styles = _style_names(root)
            preferred = "Intense Quote" if "Intense Quote" in styles else "Quote" if "Quote" in styles else None
            paragraph = _docx_paragraph(target, root, preferred)
            _docx_inline(paragraph, node)
        elif name == "pre":
            paragraph = _docx_paragraph(target, root)
            text = node.get_text().replace("\r\n", "\n").rstrip("\n")
            for index, line in enumerate(text.split("\n")):
                if index:
                    paragraph.add_run().add_break()
                run = paragraph.add_run(line)
                _set_run_font(run, "Consolas")
                run.font.size = Pt(9.5)
            _shade_paragraph(paragraph, "F4F2EC")
        elif name == "hr":
            if node.get("data-page-break") == "true" or "page-break" in (node.get("class") or []):
                if target is root:
                    root.add_page_break()
            else:
                paragraph = _docx_paragraph(target, root)
                _bottom_border(paragraph)
        elif name in {"div", "section", "article", "main", "body", "html", "figure"}:
            if node.get("data-page-break") == "true" or "page-break" in (node.get("class") or []):
                if target is root:
                    root.add_page_break()
            elif node.get("data-callout"):
                kind = str(node.get("data-callout") or "note").lower()
                palette = {
                    "note": ("EEF6F3", "176B5B"),
                    "tip": ("F2F7EC", "2F6F2D"),
                    "warning": ("FDF4E7", "9A5B13"),
                }
                bg_hex, accent_hex = palette.get(kind, palette["note"])
                paragraph = _docx_paragraph(target, root)
                _shade_paragraph(paragraph, bg_hex)
                _left_border(paragraph, accent_hex)
                _docx_inline(paragraph, node)
            else:
                _docx_blocks(root, target, node)
        elif name == "figcaption":
            paragraph = _docx_paragraph(target, root)
            _apply_css(node, {"italic": True, "font_size": 9.5})
            _docx_inline(paragraph, node)
        elif name == "table":
            _docx_table(root, target, node)
        elif name == "img":
            paragraph = _docx_paragraph(target, root)
            _docx_picture(paragraph, node)
        elif name == "br":
            paragraph = _docx_paragraph(target, root)
            paragraph.add_run().add_break()
        else:
            text = node.get_text().strip()
            if text:
                paragraph = _docx_paragraph(target, root)
                _docx_inline(paragraph, node)


def html_to_docx(html_content: str, title: str | None = None) -> bytes:
    """Convert TipTap/HTML markup into a real .docx file with formatting."""
    soup = BeautifulSoup(html_content or "", "html.parser")
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(8)
    normal.paragraph_format.line_spacing = 1.15
    if title:
        document.core_properties.title = title
        document.core_properties.author = "All in One Editor"
    _docx_blocks(document, document, soup)
    if not document.paragraphs and not document.tables:
        document.add_paragraph("")
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()
