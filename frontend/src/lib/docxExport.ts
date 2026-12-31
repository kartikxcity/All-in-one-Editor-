import { BorderStyle, Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { triggerDownload } from './api';

/**
 * Export a plain text or Markdown document as a real .docx using the `docx`
 * package. Markdown is parsed at a block level (headings, lists, quotes, code)
 * with a lightweight inline parser for bold / italic / code / links.
 */
function inlineRuns(text: string, markdown: boolean): TextRun[] {
  if (!markdown) return [new TextRun({ text })];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  const parts = text.split(pattern).filter((part) => part.length > 0);
  if (!parts.length) return [new TextRun({ text: '' })];

  return parts.map((part) => {
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return new TextRun({ text: part.slice(2, -2), bold: true });
    }
    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return new TextRun({ text: part.slice(1, -1), italics: true });
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return new TextRun({ text: part.slice(1, -1), font: 'Consolas', size: 20 });
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      return new TextRun({ text: link[1], color: '176B5B' });
    }
    return new TextRun({ text: part });
  });
}

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

export async function exportTextAsDocx(text: string, filename: string, markdown: boolean): Promise<void> {
  const children: Paragraph[] = [];
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n');
  let paragraphLines: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  const flushParagraph = () => {
    if (!paragraphLines.length) return;
    const runs: TextRun[] = [];
    paragraphLines.forEach((line, index) => {
      runs.push(...inlineRuns(line, markdown));
      if (index < paragraphLines.length - 1) runs.push(new TextRun({ break: 1 }));
    });
    children.push(new Paragraph({ children: runs, spacing: { after: 180, line: 320 } }));
    paragraphLines = [];
  };

  const flushCode = () => {
    if (!codeLines.length) return;
    codeLines.forEach((line, index) => {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 18 })],
          shading: { fill: 'F4F2EC' },
          spacing: { after: index === codeLines.length - 1 ? 180 : 0, line: 260 },
        }),
      );
    });
    codeLines = [];
  };

  for (const rawLine of lines) {
    if (rawLine.trim().startsWith('```')) {
      flushParagraph();
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    if (markdown) {
      const heading = rawLine.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        flushParagraph();
        children.push(
          new Paragraph({
            children: inlineRuns(heading[2], true),
            heading: HEADINGS[Math.min(heading[1].length, 6) - 1],
            spacing: { before: 240, after: 120 },
          }),
        );
        continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(rawLine)) {
        flushParagraph();
        children.push(new Paragraph({ text: '', border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D8D4CA', space: 1 } }, spacing: { after: 180 } }));
        continue;
      }
    }

    if (!rawLine.trim()) {
      flushParagraph();
      continue;
    }

    if (markdown) {
      const quote = rawLine.match(/^\s*>\s?(.*)$/);
      if (quote) {
        flushParagraph();
        children.push(
          new Paragraph({
            children: inlineRuns(quote[1], true),
            indent: { left: 480, right: 240 },
            spacing: { after: 140, line: 320 },
          }),
        );
        continue;
      }
      const bullet = rawLine.match(/^(\s*)[-*+]\s+(.*)$/);
      if (bullet) {
        flushParagraph();
        const level = Math.min(2, Math.floor(bullet[1].length / 2));
        children.push(
          new Paragraph({
            children: inlineRuns(bullet[2], true),
            bullet: { level },
            spacing: { after: 80, line: 300 },
          }),
        );
        continue;
      }
      const numbered = rawLine.match(/^(\s*)\d+[.)]\s+(.*)$/);
      if (numbered) {
        flushParagraph();
        children.push(
          new Paragraph({
            children: inlineRuns(numbered[2], true),
            bullet: { level: 0 },
            spacing: { after: 80, line: 300 },
          }),
        );
        continue;
      }
    }

    paragraphLines.push(rawLine);
  }

  if (inCode) flushCode();
  flushParagraph();
  if (!children.length) children.push(new Paragraph({ text: '' }));

  const document = new Document({
    creator: 'All in One Editor',
    title: filename.replace(/\.docx$/i, ''),
    styles: {
      default: {
        document: {
          run: { font: 'Calibri', size: 22, color: '1F2522' },
          paragraph: { spacing: { line: 320 } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
          },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(document);
  const url = URL.createObjectURL(blob);
  triggerDownload(url, filename.replace(/\.(txt|md|markdown)$/i, '.docx'));
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
