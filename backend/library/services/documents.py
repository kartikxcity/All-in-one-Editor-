"""Round-trip helpers for editable documents.

* TipTap HTML  -> .docx  (autosave of Word documents)
* HTML / Markdown / plain text -> PDF (export from the document editor)
"""

from __future__ import annotations

import html
import io
import os
from copy import copy

import markdown as markdown_lib
from bs4 import BeautifulSoup, NavigableString, Tag
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer

# ---------------------------------------------------------------------------
# Fonts for PDF export (DejaVu adds broad Unicode coverage to ReportLab)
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

INK = colors.HexColor("#1c2320")
MUTED = colors.HexColor("#5f6b65")
ACCENT = colors.HexColor("#176b5b")
RULE = colors.HexColor("#d8d4ca")
CODE_BG = colors.HexColor("#f4f2ec")
QUOTE_BG = colors.HexColor("#f7f5ef")


# ===========================================================================
# HTML -> DOCX
# ===========================================================================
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


def _docx_inline(paragraph, node, fmt: dict | None = None) -> None:
    fmt = fmt or {}
    if isinstance(node, NavigableString):
        text = str(node).replace("\xa0", " ")
        if not text:
            return
        run = paragraph.add_run(text)
        run.bold = fmt.get("bold", False)
        run.italic = fmt.get("italic", False)
        run.underline = fmt.get("underline", False)
        if fmt.get("strike"):
            run.font.strike = True
        if fmt.get("code"):
            run.font.name = "Consolas"
            r_pr = run._element.get_or_add_rPr()
            r_fonts = r_pr.find(qn("w:rFonts"))
            if r_fonts is None:
                r_fonts = OxmlElement("w:rFonts")
                r_pr.append(r_fonts)
            r_fonts.set(qn("w:ascii"), "Consolas")
            r_fonts.set(qn("w:hAnsi"), "Consolas")
            run.font.size = Pt(9.5)
        if fmt.get("link"):
            run.font.color.rgb = RGBColor(0x17, 0x6B, 0x5B)
            run.underline = True
        return
    if not isinstance(node, Tag):
        return
    name = node.name.lower()
    if name == "br":
        paragraph.add_run().add_break()
        return
    if name == "img":
        alt = node.get("alt")
        if alt:
            paragraph.add_run(alt)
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
    for child in node.children:
        _docx_inline(paragraph, child, new_fmt)


def _docx_paragraph(document, style: str | None = None):
    try:
        return document.add_paragraph(style=style) if style else document.add_paragraph()
    except KeyError:
        return document.add_paragraph()


def _docx_list(document, list_tag: Tag, depth: int = 0) -> None:
    ordered = list_tag.name.lower() == "ol"
    bullet_styles = ["List Bullet", "List Bullet 2", "List Bullet 3"]
    number_styles = ["List Number", "List Number 2", "List Number 3"]
    style = (number_styles if ordered else bullet_styles)[min(depth, 2)]
    for li in list_tag.find_all("li", recursive=False):
        paragraph = _docx_paragraph(document, style)
        nested: list[Tag] = []
        for child in li.children:
            if isinstance(child, Tag) and child.name in {"ul", "ol"}:
                nested.append(child)
            else:
                _docx_inline(paragraph, child)
        for sub in nested:
            _docx_list(document, sub, depth + 1)


def _docx_blocks(document, container) -> None:
    for node in container.children:
        if isinstance(node, NavigableString):
            if str(node).strip():
                paragraph = _docx_paragraph(document)
                paragraph.add_run(str(node).strip())
            continue
        if not isinstance(node, Tag):
            continue
        name = node.name.lower()
        if name in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            level = min(int(name[1]), 4)
            paragraph = _docx_paragraph(document, f"Heading {level}")
            _docx_inline(paragraph, node)
        elif name == "p":
            paragraph = _docx_paragraph(document)
            _docx_inline(paragraph, node)
        elif name in {"ul", "ol"}:
            _docx_list(document, node)
        elif name == "blockquote":
            paragraph = _docx_paragraph(
                document, "Intense Quote" if "Intense Quote" in [s.name for s in document.styles] else "Quote"
            )
            _docx_inline(paragraph, node)
        elif name == "pre":
            paragraph = _docx_paragraph(document)
            text = node.get_text().replace("\r\n", "\n").rstrip("\n")
            for index, line in enumerate(text.split("\n")):
                if index:
                    paragraph.add_run().add_break()
                run = paragraph.add_run(line)
                run.font.name = "Consolas"
                run.font.size = Pt(9.5)
            _shade_paragraph(paragraph, "F4F2EC")
        elif name == "hr":
            paragraph = _docx_paragraph(document)
            _bottom_border(paragraph)
        elif name in {"div", "section", "article", "main", "body", "html"}:
            _docx_blocks(document, node)
        elif name == "table":
            for row in node.find_all("tr"):
                cells = row.find_all(["th", "td"])
                if cells:
                    paragraph = _docx_paragraph(document)
                    for index, cell in enumerate(cells):
                        if index:
                            paragraph.add_run("  |  ")
                        _docx_inline(paragraph, cell)
        else:
            text = node.get_text().strip()
            if text:
                paragraph = _docx_paragraph(document)
                _docx_inline(paragraph, node)


def html_to_docx(html_content: str, title: str | None = None) -> bytes:
    """Convert TipTap/HTML markup into a real .docx file."""
    soup = BeautifulSoup(html_content or "", "html.parser")
    document = Document()

    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(8)
    normal.paragraph_format.line_spacing = 1.15

    if title:
        document.core_properties.title = title

    _docx_blocks(document, soup)
    if not document.paragraphs:
        document.add_paragraph("")

    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


# ===========================================================================
# HTML -> PDF
# ===========================================================================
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
    "h1": ParagraphStyle(
        "H1", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=22, leading=28, spaceBefore=4, spaceAfter=12
    ),
    "h2": ParagraphStyle(
        "H2", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=16, leading=22, spaceBefore=12, spaceAfter=8
    ),
    "h3": ParagraphStyle(
        "H3", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=13, leading=18, spaceBefore=10, spaceAfter=6
    ),
    "h4": ParagraphStyle(
        "H4", parent=_BASE_BODY, fontName=_FONT_BOLD, fontSize=11.5, leading=16, spaceBefore=8, spaceAfter=4
    ),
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
    "list": ParagraphStyle(
        "List",
        parent=_BASE_BODY,
        leftIndent=20,
        bulletIndent=6,
        spaceAfter=4,
    ),
}

_ALIGN_STYLES: dict[tuple[str, str], ParagraphStyle] = {}
_ALIGNMENTS = {"center": TA_CENTER, "right": TA_RIGHT, "justify": TA_JUSTIFY}


def _aligned(style_key: str, tag: Tag) -> ParagraphStyle:
    style_attr = (tag.get("style") or "").lower().replace(" ", "")
    for key, alignment in _ALIGNMENTS.items():
        if f"text-align:{key}" in style_attr:
            cache_key = (style_key, key)
            if cache_key not in _ALIGN_STYLES:
                base = _STYLES[style_key]
                _ALIGN_STYLES[cache_key] = ParagraphStyle(
                    f"{base.name}-{key}", parent=base, alignment=alignment
                )
            return _ALIGN_STYLES[cache_key]
    return _STYLES[style_key]


def _pdf_inline(node) -> str:
    if isinstance(node, NavigableString):
        return html.escape(str(node).replace("\xa0", " "), quote=False)
    if not isinstance(node, Tag):
        return ""
    name = node.name.lower()
    if name == "br":
        return "<br/>"
    if name == "img":
        return html.escape(node.get("alt") or "", quote=False)
    inner = "".join(_pdf_inline(child) for child in node.children)
    if name in {"strong", "b"}:
        return f"<b>{inner}</b>"
    if name in {"em", "i"}:
        return f"<i>{inner}</i>"
    if name == "u":
        return f"<u>{inner}</u>"
    if name in {"s", "strike", "del"}:
        return f"<strike>{inner}</strike>"
    if name == "code":
        return f'<font name="{_FONT_MONO}" size="9">{inner}</font>'
    if name == "a":
        href = html.escape(node.get("href") or "", quote=True)
        if href and inner:
            return f'<link href="{href}" color="#176b5b"><u>{inner}</u></link>'
        return inner
    if name in {"sup"}:
        return f"<super>{inner}</super>"
    if name in {"sub"}:
        return f"<sub>{inner}</sub>"
    return inner


def _pdf_paragraph(markup: str, style: ParagraphStyle) -> Paragraph:
    # Convert TipTap's placeholder wrappers and empty spans into readable text.
    if not markup.strip():
        return Paragraph("&nbsp;", style)
    return Paragraph(markup, style)


def _pdf_lists(tag: Tag, story: list, depth: int = 0) -> None:
    ordered = tag.name.lower() == "ol"
    number = int(tag.get("start") or 1)
    for li in tag.find_all("li", recursive=False):
        nested: list[Tag] = []
        parts: list[str] = []
        for child in li.children:
            if isinstance(child, Tag) and child.name in {"ul", "ol"}:
                nested.append(child)
            else:
                parts.append(_pdf_inline(child))
        bullet_style = ParagraphStyle(
            f"List-{depth}",
            parent=_STYLES["list"],
            leftIndent=20 + depth * 14,
            bulletIndent=6 + depth * 14,
        )
        bullet = f"{number}." if ordered else "•"
        story.append(Paragraph("".join(parts) or "&nbsp;", bullet_style, bulletText=bullet))
        number += 1
        for sub in nested:
            _pdf_lists(sub, story, depth + 1)


def _pdf_blocks(container, story: list) -> None:
    for node in container.children:
        if isinstance(node, NavigableString):
            text = str(node).strip()
            if text:
                story.append(Paragraph(html.escape(text, quote=False), _STYLES["body"]))
            continue
        if not isinstance(node, Tag):
            continue
        name = node.name.lower()
        if name in {"h1", "h2", "h3", "h4", "h5", "h6"}:
            key = f"h{min(int(name[1]), 4)}"
            story.append(Paragraph(_pdf_inline(node), _aligned(key, node)))
        elif name == "p":
            markup = _pdf_inline(node)
            if not markup.strip():
                story.append(Spacer(1, 7))
            else:
                story.append(Paragraph(markup, _aligned("body", node)))
        elif name in {"ul", "ol"}:
            _pdf_lists(node, story)
        elif name == "blockquote":
            quote_nodes = [c for c in node.children if not (isinstance(c, Tag) and c.name == "p")]
            markup = "".join(_pdf_inline(c) for c in node.children)
            story.append(Paragraph(markup, _STYLES["quote"]))
            _ = quote_nodes
        elif name == "pre":
            code = node.get_text().replace("\r\n", "\n").rstrip("\n")
            lines = []
            for line in code.split("\n") or [""]:
                stripped = line.lstrip(" ")
                indent = len(line) - len(stripped)
                lines.append("&nbsp;" * indent + html.escape(stripped, quote=False))
            story.append(Paragraph("<br/>".join(lines) if lines else "&nbsp;", _STYLES["code"]))
        elif name == "hr":
            story.append(HRFlowable(width="100%", thickness=0.6, color=RULE, spaceBefore=6, spaceAfter=12))
        elif name in {"div", "section", "article", "main", "body", "html"}:
            _pdf_blocks(node, story)
        elif name == "table":
            for row in node.find_all("tr"):
                cells = row.find_all(["th", "td"])
                if not cells:
                    continue
                markup = " &nbsp;|&nbsp; ".join(_pdf_inline(cell).strip() for cell in cells)
                story.append(Paragraph(markup or "&nbsp;", _STYLES["body"]))
            story.append(Spacer(1, 6))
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
