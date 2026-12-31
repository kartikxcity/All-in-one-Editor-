import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { EditorContent, useEditor } from '@tiptap/react';
import { StarterKit } from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Image } from '@tiptap/extension-image';
import { BackgroundColor, Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style';
import { Highlight } from '@tiptap/extension-highlight';
import { TextAlign } from '@tiptap/extension-text-align';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlertCircle,
  Bold,
  BookOpen,
  CalendarDays,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Code2,
  Download,
  Eraser,
  Eye,
  FileDown,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  Minus,
  Paintbrush,
  PanelRight,
  PenLine,
  Printer,
  Quote,
  Redo2,
  Replace,
  Save,
  Search,
  SeparatorHorizontal,
  Strikethrough,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Table2,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { EditorHeader } from '../components/EditorHeader';
import { PageLoader, Spinner } from '../components/Spinner';
import { useToast } from '../context/ToastContext';
import { useWorkspace } from '../context/WorkspaceContext';
import {
  ApiError,
  downloadFileById,
  exportPdf,
  getDocumentContent,
  getFile,
  saveHtmlContent,
  saveTextContent,
  triggerDownload,
} from '../lib/api';
import {
  CalloutNode,
  computeWritingStats,
  extractHeadings,
  findMatches,
  LineHeightExtension,
  PageBreakNode,
  SubscriptMark,
  SuperscriptMark,
  TaskItemNode,
  TaskListNode,
  transformSelectionCase,
  type CalloutKind,
} from '../lib/docExtensions';
import { exportTextAsDocx } from '../lib/docxExport';
import type { StoredFile } from '../lib/types';

type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

function readImageAsDataUrl(file: File): Promise<{ src: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The image file could not be read.'));
    reader.onload = () => {
      const src = String(reader.result || '');
      const probe = new window.Image();
      probe.onload = () => {
        if (!probe.naturalWidth || !probe.naturalHeight) {
          reject(new Error('The image has no usable dimensions.'));
          return;
        }
        resolve({ src, width: probe.naturalWidth, height: probe.naturalHeight });
      };
      probe.onerror = () => reject(new Error('That file could not be decoded as an image.'));
      probe.src = src;
    };
    reader.readAsDataURL(file);
  });
}

const FONT_FAMILIES = ['Calibri', 'Arial', 'Georgia', 'Times New Roman', 'Cambria', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Courier New', 'Consolas'];
const FONT_SIZES = ['9pt', '10pt', '11pt', '12pt', '14pt', '16pt', '18pt', '20pt', '24pt', '28pt', '32pt', '36pt'];
const LINE_HEIGHTS = [
  { value: '1.15', label: '1.15' },
  { value: '1.0', label: '1.0' },
  { value: '1.5', label: '1.5' },
  { value: '1.75', label: '1.75' },
  { value: '2.0', label: '2.0' },
];
const QUICK_SYMBOLS = ['—', '•', '✓', '→', '©', '®', '™', '§', '±', '°'];

function pickerColor(value: unknown, fallback: string): string {
  const raw = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  const rgb = raw.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map((part) => Math.max(0, Math.min(255, Number(part))).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex}`;
  }
  return fallback;
}

// ===========================================================================
// Route page: fetch metadata + convert the file into editor-ready content
// ===========================================================================
export function DocEditorPage() {
  const { id } = useParams();
  const fileId = Number(id);
  const [loaded, setLoaded] = useState<{ file: StoredFile; content: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!Number.isFinite(fileId)) {
      setError('That file id is not valid.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setLoaded(null);
    (async () => {
      try {
        const meta = await getFile(fileId);
        if (meta.kind !== 'doc' && meta.kind !== 'text') {
          throw new Error('This file is not a document or text file, so it cannot open in the document editor.');
        }
        const document = await getDocumentContent(meta.id);
        const content =
          meta.kind === 'doc'
            ? document.html || '<p></p>'
            : document.text || '';
        if (!cancelled) setLoaded({ file: meta, content });
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Could not open this document.',
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileId, reloadKey]);

  if (loading) {
    return (
      <div className="min-h-dvh bg-canvas">
        <div className="sticky top-0 z-40 flex items-center gap-3 border-b border-line bg-surface/90 px-4 py-3 backdrop-blur-xl">
          <Link to="/" className="btn-ghost h-9 px-3 py-1.5 text-xs">
            ← Back to files
          </Link>
          <span className="text-sm font-bold text-ink">Opening document…</span>
        </div>
        <PageLoader label="Unpacking your document…" />
      </div>
    );
  }

  if (error || !loaded) {
    return (
      <div className="grid min-h-dvh place-items-center bg-canvas px-4">
        <div className="panel w-full max-w-md p-6 text-center sm:p-8">
          <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-clay-soft text-clay">
            <AlertCircle className="h-7 w-7" />
          </div>
          <h1 className="mt-4 font-display text-2xl font-semibold text-ink">Could not open this document</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">{error || 'The file could not be loaded.'}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Link to="/" className="btn-secondary">
              Back to files
            </Link>
            <button type="button" className="btn-primary" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  const mode = loaded.file.kind === 'doc' ? 'rich' : ['md', 'markdown'].includes(loaded.file.extension) ? 'markdown' : 'plain';
  return <DocWorkspace key={`${loaded.file.id}-${reloadKey}`} file={loaded.file} initialContent={loaded.content} mode={mode} />;
}

// ===========================================================================
// Editor workspace with autosave
// ===========================================================================
type EditorMode = 'rich' | 'markdown' | 'plain';

function DocWorkspace({ file: initialFile, initialContent, mode }: { file: StoredFile; initialContent: string; mode: EditorMode }) {
  const rich = mode === 'rich';
  const markdown = mode === 'markdown';
  const toast = useToast();
  const { refreshWorkspace } = useWorkspace();

  const [file, setFile] = useState(initialFile);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [saveError, setSaveError] = useState('');
  const [lastSavedAt, setLastSavedAt] = useState<Date>(new Date(initialFile.updated_at));
  const [textValue, setTextValue] = useState(rich ? '' : initialContent);
  const [mobilePane, setMobilePane] = useState<'write' | 'preview'>('write');
  const [exporting, setExporting] = useState(false);
  const [downloadingWord, setDownloadingWord] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [pageView, setPageView] = useState<'page' | 'focus'>('page');
  const [docZoom, setDocZoom] = useState(100);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [matchIndex, setMatchIndex] = useState(0);
  const [copiedFormat, setCopiedFormat] = useState<{
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    color?: string;
    backgroundColor?: string;
    fontFamily?: string;
    fontSize?: string;
  } | null>(null);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const replaceImageRef = useRef(false);
  const imageSelectionRef = useRef<{ from: number; to: number; replace: boolean } | null>(null);
  const insertImageRef = useRef<(file: File, replace?: boolean) => void>(() => {});

  const fileRef = useRef(initialFile);
  const latestRef = useRef(initialContent);
  const lastSavedRef = useRef(initialContent);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const scheduleRef = useRef<(delay?: number) => void>(() => {});
  const saveRef = useRef<() => Promise<void>>(async () => {});

  // -- autosave ------------------------------------------------------------
  const saveNow = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!dirtyRef.current || savingRef.current) return;
    savingRef.current = true;
    const snapshot = latestRef.current;
    if (mountedRef.current) {
      setSaveStatus('saving');
      setSaveError('');
    }
    try {
      const updated =
        fileRef.current.kind === 'doc'
          ? await saveHtmlContent(fileRef.current.id, snapshot)
          : await saveTextContent(fileRef.current.id, snapshot);
      lastSavedRef.current = snapshot;
      const stillDirty = latestRef.current !== snapshot;
      dirtyRef.current = stillDirty;
      if (mountedRef.current) {
        fileRef.current = updated;
        setFile(updated);
        setLastSavedAt(new Date());
        setSaveStatus(stillDirty ? 'dirty' : 'saved');
      }
      if (stillDirty) scheduleRef.current(650);
    } catch (err) {
      if (mountedRef.current) {
        setSaveStatus('error');
        setSaveError(err instanceof ApiError ? err.message : 'Autosave failed.');
      }
    } finally {
      savingRef.current = false;
    }
  }, []);

  const scheduleSave = useCallback(
    (delay = 1100) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void saveRef.current();
      }, delay);
    },
    [],
  );

  saveRef.current = saveNow;
  scheduleRef.current = scheduleSave;

  const queueTextChange = (value: string) => {
    setTextValue(value);
    latestRef.current = value;
    dirtyRef.current = true;
    if (!savingRef.current) setSaveStatus('dirty');
    setSaveError('');
    scheduleRef.current(1100);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4] },
        link: { openOnClick: false, autolink: true },
      }),
      Placeholder.configure({ placeholder: 'Start writing your document…' }),
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      BackgroundColor,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Image.configure({ inline: true, allowBase64: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      SuperscriptMark,
      SubscriptMark,
      LineHeightExtension,
      PageBreakNode,
      CalloutNode,
      TaskListNode,
      TaskItemNode,
    ],
    content: rich ? initialContent : '',
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: 'tiptap',
        spellcheck: 'true',
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith('image/'));
        if (!files.length) return false;
        event.preventDefault();
        replaceImageRef.current = false;
        imageSelectionRef.current = { from: _view.state.selection.from, to: _view.state.selection.to, replace: false };
        insertImageRef.current(files[0], false);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files || []).filter((file) => file.type.startsWith('image/'));
        if (!files.length) return false;
        event.preventDefault();
        replaceImageRef.current = false;
        imageSelectionRef.current = { from: _view.state.selection.from, to: _view.state.selection.to, replace: false };
        insertImageRef.current(files[0], false);
        return true;
      },
    },
    onUpdate: ({ editor: currentEditor }) => {
      latestRef.current = currentEditor.getHTML();
      dirtyRef.current = true;
      if (!savingRef.current) setSaveStatus('dirty');
      setSaveError('');
      scheduleRef.current(1100);
    },
  });

  const insertImageFile = async (picked: File, replace = false) => {
    if (!picked.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(picked.name)) {
      toast.error('Not an image', 'Choose a PNG, JPEG, WebP, GIF or BMP file.');
      return;
    }
    if (picked.size > 30 * 1024 * 1024) {
      toast.error('Image is too large', 'Please choose an image under 30 MB.');
      return;
    }
    try {
      const { src, width, height } = await readImageAsDataUrl(picked);
      // Keep the original bytes (and resolution) for the downloaded Word file,
      // but display large photos at a comfortable page width.
      const maxWidth = 560;
      const shownWidth = width > maxWidth ? maxWidth : width;
      const shownHeight = Math.max(1, Math.round((height * shownWidth) / Math.max(1, width)));
      const alt = picked.name.replace(/\.[^.]+$/, '');
      if (!editor) return;
      const captured = imageSelectionRef.current;
      if (replace && (captured?.replace || editor.isActive('image'))) {
        const chain = editor.chain().focus();
        if (captured?.replace) chain.setNodeSelection(captured.from);
        chain.updateAttributes('image', { src, alt, width: shownWidth, height: shownHeight }).run();
        toast.success('Image replaced', 'Save happens automatically.');
      } else {
        // If the user never placed a caret (freshly opened document), append
        // at the end instead of silently dropping the picture at position 0.
        const position: number | 'end' = captured && !captured.replace ? captured.from : 'end';
        editor.chain().focus(position).setImage({ src, alt, width: shownWidth, height: shownHeight }).run();
        toast.success('Image added', 'Save happens automatically.');
      }
    } catch (err) {
      toast.error('Could not add the image', err instanceof Error ? err.message : 'Please try another picture.');
    }
  };
  insertImageRef.current = (picked, replace) => {
    void insertImageFile(picked, replace);
  };

  // Flush pending edits when leaving the page, warn if a save is still queued.
  useEffect(() => {
    mountedRef.current = true;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && dirtyRef.current) void saveRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveRef.current();
      } else if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'f' || event.key.toLowerCase() === 'h')) {
        event.preventDefault();
        setFindOpen(true);
        window.setTimeout(() => findInputRef.current?.focus(), 30);
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('keydown', onKeyDown);
      mountedRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (dirtyRef.current) {
        const snapshot = latestRef.current;
        const current = fileRef.current;
        if (current.kind === 'doc') void saveHtmlContent(current.id, snapshot).catch(() => undefined);
        else void saveTextContent(current.id, snapshot).catch(() => undefined);
      }
    };
  }, []);

  // -- derived values ------------------------------------------------------
  const plainText = rich ? editor?.getText() || initialContent.replace(/<[^>]+>/g, ' ') : textValue;
  const writingStats = useMemo(() => computeWritingStats(plainText), [plainText]);
  const { words, characters } = writingStats;
  const headings = useMemo(() => (rich && editor ? extractHeadings(editor.state.doc) : []), [rich, editor, editor?.state.doc]);
  const richMatches = useMemo(() => {
    if (!rich || !editor || !findOpen || !findQuery) return [];
    return findMatches(editor.state.doc, findQuery, matchCase);
  }, [rich, editor, editor?.state.doc, findOpen, findQuery, matchCase]);

  const textMatches = useMemo(() => {
    if (rich || !findOpen || !findQuery) return [];
    const haystack = matchCase ? textValue : textValue.toLowerCase();
    const needle = matchCase ? findQuery : findQuery.toLowerCase();
    const list: { from: number; to: number }[] = [];
    let offset = 0;
    while (needle && offset <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, offset);
      if (idx === -1) break;
      list.push({ from: idx, to: idx + findQuery.length });
      offset = idx + Math.max(1, needle.length);
    }
    return list;
  }, [rich, findOpen, findQuery, matchCase, textValue]);

  const matches = rich ? richMatches : textMatches;

  const jumpToMatch = useCallback(
    (idx: number) => {
      if (!matches.length) return;
      const safe = ((idx % matches.length) + matches.length) % matches.length;
      setMatchIndex(safe);
      const match = matches[safe];
      if (rich && editor) {
        editor.chain().focus().setTextSelection({ from: match.from, to: match.to }).scrollIntoView().run();
      } else if (!rich && textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(match.from, match.to);
      }
    },
    [matches, rich, editor],
  );

  const replaceCurrent = () => {
    if (!matches.length) return;
    const safe = Math.min(matchIndex, matches.length - 1);
    const match = matches[safe];
    if (rich && editor) {
      editor.chain().focus().insertContentAt({ from: match.from, to: match.to }, replaceQuery).run();
    } else if (!rich) {
      const next = textValue.slice(0, match.from) + replaceQuery + textValue.slice(match.to);
      queueTextChange(next);
    }
  };

  const replaceAll = () => {
    if (!matches.length) return;
    if (rich && editor) {
      let tr = editor.state.tr;
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const m = matches[i];
        tr = tr.insertText(replaceQuery, m.from, m.to);
      }
      editor.view.dispatch(tr);
      toast.success('Replaced all', `${matches.length} ${matches.length === 1 ? 'match' : 'matches'} updated.`);
    } else if (!rich) {
      let next = textValue;
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const m = matches[i];
        next = next.slice(0, m.from) + replaceQuery + next.slice(m.to);
      }
      queueTextChange(next);
      toast.success('Replaced all', `${matches.length} ${matches.length === 1 ? 'match' : 'matches'} updated.`);
    }
  };

  const toggleFormatPainter = () => {
    if (!editor) return;
    if (copiedFormat) {
      const chain = editor.chain().focus();
      if (copiedFormat.bold) chain.setBold();
      else chain.unsetBold();
      if (copiedFormat.italic) chain.setItalic();
      else chain.unsetItalic();
      if (copiedFormat.underline) chain.setUnderline();
      else chain.unsetUnderline();
      if (copiedFormat.strike) chain.setStrike();
      else chain.unsetStrike();
      if (copiedFormat.color) chain.setColor(copiedFormat.color);
      else chain.unsetColor();
      if (copiedFormat.backgroundColor) chain.setBackgroundColor(copiedFormat.backgroundColor);
      else chain.unsetBackgroundColor();
      if (copiedFormat.fontFamily) chain.setFontFamily(copiedFormat.fontFamily);
      else chain.unsetFontFamily();
      if (copiedFormat.fontSize) chain.setFontSize(copiedFormat.fontSize);
      else chain.unsetFontSize();
      chain.run();
      setCopiedFormat(null);
      toast.success('Formatting applied', 'Copied style applied to selection.');
      return;
    }
    const attrs = editor.getAttributes('textStyle') || {};
    setCopiedFormat({
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      underline: editor.isActive('underline'),
      strike: editor.isActive('strike'),
      color: attrs.color ? String(attrs.color) : undefined,
      backgroundColor: attrs.backgroundColor ? String(attrs.backgroundColor) : undefined,
      fontFamily: attrs.fontFamily ? String(attrs.fontFamily) : undefined,
      fontSize: attrs.fontSize ? String(attrs.fontSize) : undefined,
    });
    toast.success('Format copied', 'Select target text and click Format Painter again to apply.');
  };

  const insertDateStamp = () => {
    const stamp = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    if (rich && editor) {
      editor.chain().focus().insertContent(stamp).run();
    } else if (!rich && textareaRef.current) {
      const el = textareaRef.current;
      const start = el.selectionStart ?? textValue.length;
      const end = el.selectionEnd ?? textValue.length;
      queueTextChange(textValue.slice(0, start) + stamp + textValue.slice(end));
    }
  };

  const resizeSelectedImage = (widthPercent: number) => {
    if (!editor || !editor.isActive('image')) return;
    const widthPx = Math.round(580 * (widthPercent / 100));
    editor.chain().focus().updateAttributes('image', { width: widthPx, height: null }).run();
  };

  const previewHtml = useMemo(() => {
    if (!markdown) return '';
    try {
      const html = marked.parse(textValue, { async: false, gfm: true, breaks: true }) as string;
      return DOMPurify.sanitize(html);
    } catch {
      return '';
    }
  }, [markdown, textValue]);

  // -- actions -------------------------------------------------------------
  const handleSave = () => {
    void saveNow();
  };

  const handleExportPdf = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      if (dirtyRef.current) await saveNow();
      const format: 'html' | 'markdown' | 'text' = rich ? 'html' : markdown ? 'markdown' : 'text';
      const content = rich ? editor?.getHTML() || latestRef.current : latestRef.current;
      const res = await exportPdf(file.id, format, content);
      triggerDownload(res.download.url, res.file.name);
      toast.success('PDF exported', `${res.file.name} was saved to your library and downloaded.`);
      void refreshWorkspace();
    } catch (err) {
      toast.error('Export failed', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setExporting(false);
    }
  };

  const handleExportDocx = async () => {
    try {
      await exportTextAsDocx(latestRef.current, file.name, markdown);
      toast.success('Word file downloaded', 'Check your browser downloads for the .docx file.');
    } catch {
      toast.error('Could not build the Word file', 'Please try again.');
    }
  };

  const handleDownloadWord = async () => {
    if (downloadingWord) return;
    setDownloadingWord(true);
    try {
      if (dirtyRef.current) {
        // Let an in-flight autosave finish, then flush the latest HTML so the
        // downloaded .docx contains the formatting and pictures on screen.
        const started = Date.now();
        while (savingRef.current && Date.now() - started < 10_000) {
          await new Promise((resolve) => window.setTimeout(resolve, 80));
        }
        await saveNow();
      }
      await downloadFileById(fileRef.current.id, fileRef.current.name);
      toast.success('Word file downloaded', `${fileRef.current.name} keeps its formatting and pictures.`);
    } catch (err) {
      toast.error('Download failed', err instanceof ApiError ? err.message : 'Please try again.');
    } finally {
      setDownloadingWord(false);
    }
  };

  const statusNode =
    saveStatus === 'saving' ? (
      <>
        <Spinner className="h-3.5 w-3.5" /> Saving…
      </>
    ) : saveStatus === 'dirty' ? (
      <>
        <CircleDot className="h-3.5 w-3.5 text-gold" /> Unsaved changes
      </>
    ) : saveStatus === 'error' ? (
      <span className="inline-flex items-center gap-1 text-clay" title={saveError}>
        <AlertCircle className="h-3.5 w-3.5" /> Autosave failed — press Save to retry
      </span>
    ) : (
      <>
        <Check className="h-3.5 w-3.5 text-brand" />
        {`Saved · ${lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
      </>
    );

  const actions = (
    <>
      <button
        type="button"
        className={clsx('btn-secondary h-9 gap-1.5 rounded-xl px-2.5 py-2 text-xs', findOpen && 'border-brand bg-brand-soft text-brand')}
        onClick={() => {
          setFindOpen((v) => !v);
          if (!findOpen) window.setTimeout(() => findInputRef.current?.focus(), 30);
        }}
        title="Find and replace (Ctrl+F)"
      >
        <Search className="h-3.5 w-3.5" />
        <span className="hidden md:inline">Find</span>
      </button>
      <button
        type="button"
        className={clsx('btn-secondary h-9 gap-1.5 rounded-xl px-2.5 py-2 text-xs', outlineOpen && 'border-brand bg-brand-soft text-brand')}
        onClick={() => setOutlineOpen((v) => !v)}
        title="Toggle document outline & writing insights"
      >
        <PanelRight className="h-3.5 w-3.5" />
        <span className="hidden md:inline">Outline</span>
      </button>
      <button
        type="button"
        className="btn-secondary hidden h-9 gap-1.5 rounded-xl px-2.5 py-2 text-xs sm:inline-flex"
        onClick={() => window.print()}
        title="Print or Save via browser print dialog (Ctrl+P)"
      >
        <Printer className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        className="btn-secondary h-9 gap-1.5 rounded-xl px-3 py-2 text-xs"
        onClick={handleSave}
        disabled={saveStatus === 'saved' || saveStatus === 'saving'}
        title="Save now (Ctrl+S)"
      >
        {saveStatus === 'saving' ? <Spinner className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
        Save
      </button>
      <button
        type="button"
        className="btn-secondary h-9 gap-1.5 rounded-xl px-3 py-2 text-xs"
        onClick={() => void (rich ? handleDownloadWord() : handleExportDocx())}
        disabled={rich && downloadingWord}
        title={rich ? 'Download the saved Word document with formatting and pictures' : 'Download as a Word document'}
      >
        {rich ? <Download className="h-3.5 w-3.5" /> : <FileDown className="h-3.5 w-3.5" />}
        {rich ? (downloadingWord ? 'Preparing…' : 'Download Word') : 'Word'}
      </button>
      <button
        type="button"
        className="btn-primary h-9 gap-1.5 rounded-xl px-3.5 py-2 text-xs"
        onClick={() => void handleExportPdf()}
        disabled={exporting}
        title="Create a PDF copy in your library"
      >
        {exporting ? <Spinner className="h-3.5 w-3.5 text-brand-fg" /> : <FileDown className="h-3.5 w-3.5" />}
        {exporting ? 'Exporting…' : 'Export PDF'}
      </button>
    </>
  );

  // -- markdown editing helpers -------------------------------------------
  const applyWrap = (before: string, after: string, placeholder: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const selected = textValue.slice(start, end);
    const inner = selected || placeholder;
    const next = textValue.slice(0, start) + before + inner + after + textValue.slice(end);
    queueTextChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursorStart = start + before.length;
      el.setSelectionRange(cursorStart, cursorStart + inner.length);
    });
  };

  const applyLinePrefix = (prefix: string | ((index: number) => string)) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const lineStart = textValue.lastIndexOf('\n', start - 1) + 1;
    const lineEndIndex = textValue.indexOf('\n', end);
    const lineEnd = lineEndIndex === -1 ? textValue.length : lineEndIndex;
    const block = textValue.slice(lineStart, lineEnd);
    const prefixed = block
      .split('\n')
      .map((line, index) => `${typeof prefix === 'function' ? prefix(index) : prefix}${line}`)
      .join('\n');
    const next = textValue.slice(0, lineStart) + prefixed + textValue.slice(lineEnd);
    queueTextChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(lineStart + prefixed.length, lineStart + prefixed.length);
    });
  };

  // -- render --------------------------------------------------------------
  const toolbarDivider = <span className="mx-1 h-5 w-px bg-line" aria-hidden="true" />;
  const textStyleAttrs = editor?.getAttributes('textStyle') || {};
  const paragraphAttrs = editor?.getAttributes(editor.isActive('heading') ? 'heading' : 'paragraph') || {};
  const currentFontFamily = String(textStyleAttrs.fontFamily || '').replace(/^['"]|['"]$/g, '');
  const currentFontSize = String(textStyleAttrs.fontSize || '');
  const currentLineHeight = String(paragraphAttrs.lineHeight || '');
  const currentTextColor = pickerColor(textStyleAttrs.color, '#1f2522');
  const currentHighlight = pickerColor(textStyleAttrs.backgroundColor, '#fff176');
  const tableButtonClass =
    'h-8 shrink-0 rounded-lg border border-line bg-surface px-2 text-[11px] font-bold text-muted transition-colors hover:bg-ink/[0.05] hover:text-ink';

  return (
    <div className="min-h-dvh bg-canvas">
      <EditorHeader file={file} status={statusNode} actions={actions} />

      <div
        className={clsx(
          'mx-auto w-full px-3 py-4 sm:px-6 sm:py-6',
          outlineOpen ? 'max-w-[78rem]' : rich ? (pageView === 'focus' ? 'max-w-4xl' : 'max-w-[54rem]') : 'max-w-6xl',
        )}
      >
        {/* Find & Replace bar */}
        {findOpen && (
          <div className="no-print mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface p-2.5 shadow-card">
            <div className="relative min-w-[11rem] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <input
                ref={findInputRef}
                value={findQuery}
                onChange={(e) => {
                  setFindQuery(e.target.value);
                  setMatchIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') jumpToMatch(e.shiftKey ? matchIndex - 1 : matchIndex + 1);
                  if (e.key === 'Escape') setFindOpen(false);
                }}
                placeholder="Find in document…"
                className="field h-9 pl-8 pr-2 text-xs"
              />
            </div>
            <div className="relative min-w-[10rem] flex-1">
              <Replace className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
              <input
                value={replaceQuery}
                onChange={(e) => setReplaceQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') replaceCurrent();
                }}
                placeholder="Replace with…"
                className="field h-9 pl-8 pr-2 text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => setMatchCase((v) => !v)}
              aria-pressed={matchCase}
              title="Match case"
              className={clsx(
                'h-9 rounded-xl border px-2.5 text-xs font-extrabold transition-colors',
                matchCase ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-surface text-muted hover:text-ink',
              )}
            >
              Aa
            </button>
            <span className="min-w-[4.5rem] text-center text-xs font-bold tabular-nums text-muted">
              {findQuery ? (matches.length ? `${(matchIndex % matches.length) + 1} / ${matches.length}` : '0 / 0') : '0'}
            </span>
            <button
              type="button"
              className="btn-secondary h-9 px-2.5 text-xs"
              disabled={!matches.length}
              onClick={() => jumpToMatch(matchIndex - 1)}
              title="Previous match"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="btn-secondary h-9 px-2.5 text-xs"
              disabled={!matches.length}
              onClick={() => jumpToMatch(matchIndex + 1)}
              title="Next match"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              className="btn-secondary h-9 px-3 text-xs"
              disabled={!matches.length}
              onClick={replaceCurrent}
            >
              Replace
            </button>
            <button
              type="button"
              className="btn-primary h-9 px-3 text-xs"
              disabled={!matches.length}
              onClick={replaceAll}
            >
              Replace all
            </button>
            <button
              type="button"
              className="icon-btn h-8 w-8"
              aria-label="Close find and replace"
              onClick={() => setFindOpen(false)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Rich text toolbar */}
        {rich && (
          <>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
              aria-label="Choose a picture to insert into the document"
              tabIndex={-1}
              className="sr-only"
              onChange={(event) => {
                const picked = event.target.files?.[0];
                event.target.value = '';
                if (picked) insertImageRef.current(picked, replaceImageRef.current);
              }}
            />
          <div className="no-print scrollbar-slim mb-3 flex flex-wrap items-center gap-0.5 rounded-2xl border border-line bg-surface p-1.5 shadow-card">
            <FmtButton label="Undo" onClick={() => editor?.chain().focus().undo().run()} disabled={!editor || !editor.can().chain().focus().undo().run()}>
              <Undo2 className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Redo" onClick={() => editor?.chain().focus().redo().run()} disabled={!editor || !editor.can().chain().focus().redo().run()}>
              <Redo2 className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton
              label={copiedFormat ? 'Apply copied formatting' : 'Format Painter (copy selection style)'}
              active={Boolean(copiedFormat)}
              onClick={toggleFormatPainter}
            >
              <Paintbrush className="h-[16px] w-[16px]" />
            </FmtButton>
            {toolbarDivider}
            <FmtButton label="Heading 1" active={editor?.isActive('heading', { level: 1 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}>
              <Heading1 className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton label="Heading 2" active={editor?.isActive('heading', { level: 2 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}>
              <Heading2 className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton label="Heading 3" active={editor?.isActive('heading', { level: 3 })} onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}>
              <Heading3 className="h-[18px] w-[18px]" />
            </FmtButton>
            {toolbarDivider}
            <FmtButton label="Bold" active={editor?.isActive('bold')} onClick={() => editor?.chain().focus().toggleBold().run()}>
              <Bold className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Italic" active={editor?.isActive('italic')} onClick={() => editor?.chain().focus().toggleItalic().run()}>
              <Italic className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Underline" active={editor?.isActive('underline')} onClick={() => editor?.chain().focus().toggleUnderline().run()}>
              <UnderlineIcon className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Strikethrough" active={editor?.isActive('strike')} onClick={() => editor?.chain().focus().toggleStrike().run()}>
              <Strikethrough className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Superscript" active={editor?.isActive('superscript')} onClick={() => editor?.chain().focus().toggleSuperscript().run()}>
              <SuperscriptIcon className="h-[16px] w-[16px]" />
            </FmtButton>
            <FmtButton label="Subscript" active={editor?.isActive('subscript')} onClick={() => editor?.chain().focus().toggleSubscript().run()}>
              <SubscriptIcon className="h-[16px] w-[16px]" />
            </FmtButton>
            <FmtButton label="Clear formatting" onClick={() => editor?.chain().focus().unsetAllMarks().clearNodes().run()}>
              <Eraser className="h-[16px] w-[16px]" />
            </FmtButton>
            {toolbarDivider}
            <select
              aria-label="Font family"
              title="Font family"
              value={currentFontFamily}
              onChange={(event) => {
                if (event.target.value) editor?.chain().focus().setFontFamily(event.target.value).run();
                else editor?.chain().focus().unsetFontFamily().run();
              }}
              className="h-9 max-w-[8.5rem] shrink-0 rounded-xl border border-line bg-surface px-2 text-xs font-semibold text-ink outline-none"
            >
              <option value="">Font</option>
              {FONT_FAMILIES.map((family) => (
                <option key={family} value={family}>{family}</option>
              ))}
              {currentFontFamily && !FONT_FAMILIES.includes(currentFontFamily) && (
                <option value={currentFontFamily}>{currentFontFamily}</option>
              )}
            </select>
            <select
              aria-label="Font size"
              title="Font size"
              value={currentFontSize}
              onChange={(event) => {
                if (event.target.value) editor?.chain().focus().setFontSize(event.target.value).run();
                else editor?.chain().focus().unsetFontSize().run();
              }}
              className="h-9 w-[4.5rem] shrink-0 rounded-xl border border-line bg-surface px-2 text-xs font-semibold text-ink outline-none"
            >
              <option value="">Size</option>
              {FONT_SIZES.map((size) => (
                <option key={size} value={size}>{size}</option>
              ))}
              {currentFontSize && !FONT_SIZES.includes(currentFontSize) && (
                <option value={currentFontSize}>{currentFontSize}</option>
              )}
            </select>
            <select
              aria-label="Line spacing"
              title="Line spacing"
              value={currentLineHeight}
              onChange={(event) => {
                if (event.target.value) editor?.chain().focus().setLineHeight(event.target.value).run();
                else editor?.chain().focus().unsetLineHeight().run();
              }}
              className="h-9 w-[4.5rem] shrink-0 rounded-xl border border-line bg-surface px-2 text-xs font-semibold text-ink outline-none"
            >
              <option value="">Spacing</option>
              {LINE_HEIGHTS.map((lh) => (
                <option key={lh.value} value={lh.value}>{lh.label}×</option>
              ))}
            </select>
            <label
              title="Text colour"
              className="relative grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-xl text-xs font-extrabold text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
            >
              <span className="text-[13px] font-black" style={{ color: currentTextColor }}>A</span>
              <span className="absolute bottom-1 h-[3px] w-4 rounded-full" style={{ background: currentTextColor }} />
              <input
                type="color"
                aria-label="Text colour"
                value={currentTextColor}
                onChange={(event) => editor?.chain().focus().setColor(event.target.value).run()}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </label>
            <FmtButton
              label={textStyleAttrs.backgroundColor ? 'Remove highlight' : 'Highlight'}
              active={Boolean(textStyleAttrs.backgroundColor)}
              onClick={() => {
                if (textStyleAttrs.backgroundColor) editor?.chain().focus().unsetBackgroundColor().run();
                else editor?.chain().focus().setBackgroundColor('#fff176').run();
              }}
            >
              <Highlighter className="h-[17px] w-[17px]" />
            </FmtButton>
            <label
              title="Highlight colour"
              className="relative grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-xl transition-colors hover:bg-ink/[0.06]"
            >
              <span className="h-4 w-4 rounded-md border border-ink/15" style={{ background: currentHighlight }} />
              <input
                type="color"
                aria-label="Highlight colour"
                value={currentHighlight}
                onChange={(event) => editor?.chain().focus().setBackgroundColor(event.target.value).run()}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </label>
            {toolbarDivider}
            <FmtButton label="Align left" active={editor?.isActive({ textAlign: 'left' })} onClick={() => editor?.chain().focus().setTextAlign('left').run()}>
              <AlignLeft className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Align centre" active={editor?.isActive({ textAlign: 'center' })} onClick={() => editor?.chain().focus().setTextAlign('center').run()}>
              <AlignCenter className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Align right" active={editor?.isActive({ textAlign: 'right' })} onClick={() => editor?.chain().focus().setTextAlign('right').run()}>
              <AlignRight className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Justify" active={editor?.isActive({ textAlign: 'justify' })} onClick={() => editor?.chain().focus().setTextAlign('justify').run()}>
              <AlignJustify className="h-[17px] w-[17px]" />
            </FmtButton>
            {toolbarDivider}
            <FmtButton label="Bullet list" active={editor?.isActive('bulletList')} onClick={() => editor?.chain().focus().toggleBulletList().run()}>
              <List className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton label="Numbered list" active={editor?.isActive('orderedList')} onClick={() => editor?.chain().focus().toggleOrderedList().run()}>
              <ListOrdered className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton label="Checklist" active={editor?.isActive('taskList')} onClick={() => editor?.chain().focus().toggleTaskList().run()}>
              <CheckSquare className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Quote" active={editor?.isActive('blockquote')} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>
              <Quote className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton
              label="Callout box (Note / Tip / Warning)"
              active={editor?.isActive('callout')}
              onClick={() => {
                if (!editor) return;
                if (!editor.isActive('callout')) {
                  editor.chain().focus().toggleCallout('note').run();
                } else {
                  const currentKind = (editor.getAttributes('callout').kind || 'note') as CalloutKind;
                  const order: CalloutKind[] = ['note', 'tip', 'warning'];
                  const next = order[(order.indexOf(currentKind) + 1) % order.length];
                  if (next === 'note') editor.chain().focus().toggleCallout('note').run();
                  else editor.chain().focus().toggleCallout(next).run();
                }
              }}
            >
              <Lightbulb className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Code block" active={editor?.isActive('codeBlock')} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}>
              <Code2 className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton label="Divider" onClick={() => editor?.chain().focus().setHorizontalRule().run()}>
              <Minus className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton label="Insert page break" onClick={() => editor?.chain().focus().setPageBreak().run()}>
              <SeparatorHorizontal className="h-[17px] w-[17px]" />
            </FmtButton>
            <FmtButton
              label="Link"
              active={editor?.isActive('link')}
              onClick={() => {
                if (!editor) return;
                const previous = String(editor.getAttributes('link').href || '');
                const input = window.prompt('Link URL (leave empty to remove)', previous || 'https://');
                if (input === null) return;
                const url = input.trim();
                if (!url) {
                  editor.chain().focus().extendMarkRange('link').unsetLink().run();
                  return;
                }
                editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
              }}
            >
              <Link2 className="h-[17px] w-[17px]" />
            </FmtButton>
            {toolbarDivider}
            <FmtButton
              label={editor?.isActive('image') ? 'Replace selected picture' : 'Insert picture'}
              active={editor?.isActive('image')}
              onClick={() => {
                if (!editor) return;
                const { from, to } = editor.state.selection;
                const selectedImage = editor.isActive('image');
                replaceImageRef.current = selectedImage;
                imageSelectionRef.current = selectedImage
                  ? { from, to, replace: true }
                  : from === 0 && to === 0
                    ? null
                    : { from, to, replace: false };
                imageInputRef.current?.click();
              }}
            >
              <ImagePlus className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton
              label="Insert table"
              active={editor?.isActive('table')}
              onClick={() => editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
            >
              <Table2 className="h-[18px] w-[18px]" />
            </FmtButton>
            <FmtButton label="Insert today's date" onClick={insertDateStamp}>
              <CalendarDays className="h-[16px] w-[16px]" />
            </FmtButton>
            <div className="relative">
              <button
                type="button"
                onClick={() => setSymbolsOpen((v) => !v)}
                className={tableButtonClass}
                title="Insert symbol or transform case"
              >
                Ω · Aa
              </button>
              {symbolsOpen && (
                <div className="absolute left-0 top-10 z-50 w-56 rounded-2xl border border-line bg-surface p-2.5 shadow-pop">
                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Symbols</p>
                  <div className="grid grid-cols-5 gap-1">
                    {QUICK_SYMBOLS.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => {
                          editor?.chain().focus().insertContent(sym).run();
                          setSymbolsOpen(false);
                        }}
                        className="grid h-8 place-items-center rounded-lg text-sm font-semibold text-ink hover:bg-brand-soft hover:text-brand"
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                  <p className="mb-1.5 mt-2.5 text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Transform selection</p>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (editor) transformSelectionCase(editor, 'upper');
                        setSymbolsOpen(false);
                      }}
                      className="rounded-lg border border-line py-1 text-[11px] font-bold text-ink hover:bg-raised"
                    >
                      UPPER
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (editor) transformSelectionCase(editor, 'lower');
                        setSymbolsOpen(false);
                      }}
                      className="rounded-lg border border-line py-1 text-[11px] font-bold text-ink hover:bg-raised"
                    >
                      lower
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (editor) transformSelectionCase(editor, 'title');
                        setSymbolsOpen(false);
                      }}
                      className="rounded-lg border border-line py-1 text-[11px] font-bold text-ink hover:bg-raised"
                    >
                      Title
                    </button>
                  </div>
                </div>
              )}
            </div>
            {editor?.isActive('image') && (
              <>
                {toolbarDivider}
                <button type="button" className={tableButtonClass} onClick={() => resizeSelectedImage(25)}>25%</button>
                <button type="button" className={tableButtonClass} onClick={() => resizeSelectedImage(50)}>50%</button>
                <button type="button" className={tableButtonClass} onClick={() => resizeSelectedImage(75)}>75%</button>
                <button type="button" className={tableButtonClass} onClick={() => resizeSelectedImage(100)}>100%</button>
              </>
            )}
            {editor?.isActive('table') && (
              <>
                <button type="button" className={tableButtonClass} title="Add a row below" onClick={() => editor?.chain().focus().addRowAfter().run()}>+ Row</button>
                <button type="button" className={tableButtonClass} title="Add a column to the right" onClick={() => editor?.chain().focus().addColumnAfter().run()}>+ Col</button>
                <button type="button" className={tableButtonClass} title="Delete this row" onClick={() => editor?.chain().focus().deleteRow().run()}>− Row</button>
                <button type="button" className={tableButtonClass} title="Delete this column" onClick={() => editor?.chain().focus().deleteColumn().run()}>− Col</button>
                <button type="button" className={tableButtonClass} title="Delete the whole table" onClick={() => editor?.chain().focus().deleteTable().run()}>Delete table</button>
              </>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
              <button
                type="button"
                onClick={() => setPageView((v) => (v === 'page' ? 'focus' : 'page'))}
                className={tableButtonClass}
                title="Switch between Page layout and wide Focus mode"
              >
                {pageView === 'page' ? 'Page view' : 'Focus view'}
              </button>
              <select
                aria-label="Document zoom"
                value={docZoom}
                onChange={(e) => setDocZoom(Number(e.target.value))}
                className="h-8 rounded-lg border border-line bg-surface px-1.5 text-[11px] font-bold text-muted outline-none"
              >
                <option value={85}>85%</option>
                <option value={100}>100%</option>
                <option value={115}>115%</option>
                <option value={130}>130%</option>
              </select>
              <span className="hidden pr-1 text-[11px] font-semibold tabular-nums text-faint sm:inline">
                {words.toLocaleString()} {words === 1 ? 'word' : 'words'} · {writingStats.readingMinutes}m read
              </span>
            </div>
          </div>
          </>
        )}

        {/* Markdown / plain text toolbar */}
        {!rich && (
          <>
            <div className={clsx('mb-3 flex flex-wrap items-center gap-0.5 rounded-2xl border border-line bg-surface p-1.5 shadow-card', markdown && mobilePane === 'preview' && 'hidden md:flex')}>
              {markdown ? (
                <>
                  <FmtButton label="Bold" onClick={() => applyWrap('**', '**', 'bold text')}>
                    <Bold className="h-[17px] w-[17px]" />
                  </FmtButton>
                  <FmtButton label="Italic" onClick={() => applyWrap('*', '*', 'italic text')}>
                    <Italic className="h-[17px] w-[17px]" />
                  </FmtButton>
                  <FmtButton label="Heading" onClick={() => applyLinePrefix('## ')}>
                    <Heading2 className="h-[18px] w-[18px]" />
                  </FmtButton>
                  {toolbarDivider}
                  <FmtButton label="Bullet list" onClick={() => applyLinePrefix('- ')}>
                    <List className="h-[18px] w-[18px]" />
                  </FmtButton>
                  <FmtButton label="Numbered list" onClick={() => applyLinePrefix((index) => `${index + 1}. `)}>
                    <ListOrdered className="h-[18px] w-[18px]" />
                  </FmtButton>
                  <FmtButton label="Quote" onClick={() => applyLinePrefix('> ')}>
                    <Quote className="h-[17px] w-[17px]" />
                  </FmtButton>
                  {toolbarDivider}
                  <FmtButton label="Inline code" onClick={() => applyWrap('`', '`', 'code')}>
                    <Code2 className="h-[17px] w-[17px]" />
                  </FmtButton>
                  <FmtButton label="Link" onClick={() => applyWrap('[', '](https://)', 'link text')}>
                    <Link2 className="h-[17px] w-[17px]" />
                  </FmtButton>
                </>
              ) : (
                <span className="px-2.5 py-1.5 text-xs font-semibold text-muted">
                  Plain text · saved as UTF-8, line breaks preserved
                </span>
              )}
              <span className="ml-auto shrink-0 pl-3 pr-1 text-[11px] font-semibold tabular-nums text-faint">
                {words.toLocaleString()} {words === 1 ? 'word' : 'words'} · {characters.toLocaleString()} chars
              </span>
            </div>

            {markdown && (
              <div className="mb-3 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-surface p-1 md:hidden">
                <button
                  type="button"
                  onClick={() => setMobilePane('write')}
                  className={clsx(
                    'inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold transition-colors',
                    mobilePane === 'write' ? 'bg-brand-soft text-brand' : 'text-muted',
                  )}
                >
                  <PenLine className="h-3.5 w-3.5" /> Write
                </button>
                <button
                  type="button"
                  onClick={() => setMobilePane('preview')}
                  className={clsx(
                    'inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold transition-colors',
                    mobilePane === 'preview' ? 'bg-brand-soft text-brand' : 'text-muted',
                  )}
                >
                  <Eye className="h-3.5 w-3.5" /> Preview
                </button>
              </div>
            )}
          </>
        )}

        <div className={clsx('grid gap-5', outlineOpen && 'lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start')}>
          <div className="min-w-0">
            {/* Rich document paper */}
            {rich && (
              <div
                className={clsx(
                  'doc-paper min-h-[68vh] border border-[#e6e1d7] bg-white px-5 py-8 text-[#1f2522] shadow-lift sm:px-12 sm:py-14 lg:px-16',
                  pageView === 'page' ? 'rounded-[1.5rem] sm:rounded-[1.75rem]' : 'rounded-2xl',
                )}
                style={docZoom !== 100 ? { zoom: docZoom / 100 } : undefined}
              >
                <EditorContent editor={editor} />
              </div>
            )}

            {/* Plain text paper */}
            {mode === 'plain' && (
              <div className="doc-paper rounded-[1.5rem] border border-[#e6e1d7] bg-white p-4 shadow-lift sm:rounded-[1.75rem] sm:p-8">
                <textarea
                  ref={textareaRef}
                  value={textValue}
                  onChange={(event) => queueTextChange(event.target.value)}
                  spellCheck
                  placeholder="Start typing…"
                  aria-label="Plain text editor"
                  className="block min-h-[64vh] w-full resize-y bg-transparent font-mono text-[13.5px] leading-[1.85] text-[#1f2522] outline-none placeholder:text-[#9aa29d]"
                />
              </div>
            )}

            {/* Markdown: source + preview */}
            {markdown && (
              <div className="grid gap-4 md:grid-cols-2">
                <div className={clsx('rounded-[1.5rem] border border-[#e6e1d7] bg-white p-4 shadow-lift sm:p-6', mobilePane === 'preview' && 'hidden md:block')}>
                  <textarea
                    ref={textareaRef}
                    value={textValue}
                    onChange={(event) => queueTextChange(event.target.value)}
                    spellCheck
                    placeholder="# Start writing in Markdown…"
                    aria-label="Markdown source editor"
                    className="block min-h-[62vh] w-full resize-y bg-transparent font-mono text-[13.5px] leading-[1.85] text-[#1f2522] outline-none placeholder:text-[#9aa29d]"
                  />
                </div>
                <div className={clsx('doc-paper rounded-[1.5rem] border border-[#e6e1d7] bg-white p-5 shadow-lift sm:p-8', mobilePane === 'write' && 'hidden md:block')}>
                  {previewHtml && textValue.trim() ? (
                    <div className="prose-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />
                  ) : (
                    <p className="py-4 text-sm italic text-[#8b948f]">Your formatted preview will appear here as you type.</p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Document Outline & Writing Insights sidebar */}
          {outlineOpen && (
            <aside className="no-print panel p-4 lg:sticky lg:top-[5rem]">
              <div className="flex items-center justify-between border-b border-line pb-2.5">
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-[0.14em] text-ink">
                  <BookOpen className="h-3.5 w-3.5 text-brand" />
                  Document Inspector
                </div>
                <button
                  type="button"
                  onClick={() => setOutlineOpen(false)}
                  className="icon-btn h-7 w-7"
                  aria-label="Close inspector"
                >
                  <X className="h-3.5 w-4" />
                </button>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-raised px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Words</p>
                  <p className="mt-0.5 text-base font-extrabold tabular-nums text-ink">{words.toLocaleString()}</p>
                </div>
                <div className="rounded-xl bg-raised px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Characters</p>
                  <p className="mt-0.5 text-base font-extrabold tabular-nums text-ink">{characters.toLocaleString()}</p>
                </div>
                <div className="rounded-xl bg-raised px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Read time</p>
                  <p className="mt-0.5 text-sm font-bold tabular-nums text-ink">{writingStats.readingMinutes} min</p>
                </div>
                <div className="rounded-xl bg-raised px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Avg sentence</p>
                  <p className="mt-0.5 text-sm font-bold tabular-nums text-ink">{writingStats.avgWordsPerSentence} w</p>
                </div>
              </div>
              <p className="mt-2 px-1 text-[11px] text-muted">
                {writingStats.paragraphs} {writingStats.paragraphs === 1 ? 'paragraph' : 'paragraphs'} ·{' '}
                {writingStats.sentences} {writingStats.sentences === 1 ? 'sentence' : 'sentences'} ·{' '}
                ~{writingStats.speakingMinutes}m speaking
              </p>

              {rich && (
                <div className="mt-4 border-t border-line pt-3">
                  <p className="mb-2 text-[10.5px] font-bold uppercase tracking-[0.14em] text-faint">
                    Outline ({headings.length})
                  </p>
                  {headings.length === 0 ? (
                    <p className="text-xs leading-relaxed text-muted">
                      Add Heading 1–3 blocks to build a clickable Table of Contents here.
                    </p>
                  ) : (
                    <div className="scrollbar-slim max-h-[42vh] space-y-1 overflow-y-auto pr-1">
                      {headings.map((item, idx) => (
                        <button
                          key={`${item.pos}-${idx}`}
                          type="button"
                          onClick={() => {
                            editor?.chain().focus().setTextSelection(item.pos + 1).scrollIntoView().run();
                          }}
                          style={{ paddingLeft: `${(item.level - 1) * 10 + 8}px` }}
                          className="block w-full truncate rounded-lg py-1.5 pr-2 text-left text-xs font-semibold text-muted transition-colors hover:bg-brand-soft/60 hover:text-brand"
                          title={item.text}
                        >
                          {item.text}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}

function FmtButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'grid h-9 w-9 shrink-0 place-items-center rounded-xl transition-colors disabled:pointer-events-none disabled:opacity-30',
        active ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-ink/[0.06] hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}
