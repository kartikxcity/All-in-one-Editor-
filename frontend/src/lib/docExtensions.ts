import { Extension, Mark, Node, mergeAttributes, type Editor } from '@tiptap/react';
import type { Node as PmNode } from '@tiptap/pm/model';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    superscript: {
      setSuperscript: () => ReturnType;
      toggleSuperscript: () => ReturnType;
      unsetSuperscript: () => ReturnType;
    };
    subscript: {
      setSubscript: () => ReturnType;
      toggleSubscript: () => ReturnType;
      unsetSubscript: () => ReturnType;
    };
    lineHeight: {
      setLineHeight: (lineHeight: string) => ReturnType;
      unsetLineHeight: () => ReturnType;
    };
    pageBreak: {
      setPageBreak: () => ReturnType;
    };
    callout: {
      setCallout: (kind: CalloutKind) => ReturnType;
      toggleCallout: (kind?: CalloutKind) => ReturnType;
    };
    taskList: {
      toggleTaskList: () => ReturnType;
    };
  }
}

export type CalloutKind = 'note' | 'tip' | 'warning';

export const SuperscriptMark = Mark.create({
  name: 'superscript',
  excludes: 'subscript',
  parseHTML() {
    return [
      { tag: 'sup' },
      {
        style: 'vertical-align',
        getAttrs: (value) => (value === 'super' ? {} : false),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes), 0];
  },
  addCommands() {
    return {
      setSuperscript: () => ({ commands }) => commands.setMark(this.name),
      toggleSuperscript: () => ({ commands }) => commands.toggleMark(this.name),
      unsetSuperscript: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
  addKeyboardShortcuts() {
    return {
      'Mod-.': () => this.editor.commands.toggleSuperscript(),
    };
  },
});

export const SubscriptMark = Mark.create({
  name: 'subscript',
  excludes: 'superscript',
  parseHTML() {
    return [
      { tag: 'sub' },
      {
        style: 'vertical-align',
        getAttrs: (value) => (value === 'sub' ? {} : false),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['sub', mergeAttributes(HTMLAttributes), 0];
  },
  addCommands() {
    return {
      setSubscript: () => ({ commands }) => commands.setMark(this.name),
      toggleSubscript: () => ({ commands }) => commands.toggleMark(this.name),
      unsetSubscript: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
  addKeyboardShortcuts() {
    return {
      'Mod-,': () => this.editor.commands.toggleSubscript(),
    };
  },
});

export const LineHeightExtension = Extension.create({
  name: 'lineHeight',
  addOptions() {
    return {
      types: ['heading', 'paragraph'],
    };
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (element) => element.style.lineHeight || null,
            renderHTML: (attributes) => {
              if (!attributes.lineHeight) return {};
              return { style: `line-height: ${attributes.lineHeight}` };
            },
          },
        },
      },
    ];
  },
  addCommands() {
    return {
      setLineHeight:
        (lineHeight: string) =>
        ({ commands }) =>
          this.options.types.every((type: string) => commands.updateAttributes(type, { lineHeight })),
      unsetLineHeight:
        () =>
        ({ commands }) =>
          this.options.types.every((type: string) => commands.resetAttributes(type, 'lineHeight')),
    };
  },
});

export const PageBreakNode = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-page-break]' }, { tag: 'hr[data-page-break]' }];
  },
  renderHTML() {
    return ['div', { 'data-page-break': 'true', class: 'page-break', contenteditable: 'false' }, ['span', 'Page break']];
  },
  addCommands() {
    return {
      setPageBreak:
        () =>
        ({ chain }) =>
          chain().insertContent([{ type: this.name }, { type: 'paragraph' }]).focus().run(),
    };
  },
});

export const CalloutNode = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'note',
        parseHTML: (element) => element.getAttribute('data-callout') || 'note',
        renderHTML: (attributes) => ({ 'data-callout': attributes.kind || 'note' }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-callout]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes), 0];
  },
  addCommands() {
    return {
      setCallout:
        (kind: CalloutKind) =>
        ({ commands }) =>
          commands.wrapIn(this.name, { kind }),
      toggleCallout:
        (kind: CalloutKind = 'note') =>
        ({ commands, editor }) => {
          if (editor.isActive(this.name, { kind })) {
            return commands.lift(this.name);
          }
          if (editor.isActive(this.name)) {
            return commands.updateAttributes(this.name, { kind });
          }
          return commands.wrapIn(this.name, { kind });
        },
    };
  },
});

export const TaskItemNode = Node.create({
  name: 'taskItem',
  content: 'paragraph block*',
  defining: true,
  addAttributes() {
    return {
      checked: {
        default: false,
        keepOnSplit: false,
        parseHTML: (element) => element.getAttribute('data-checked') === 'true',
        renderHTML: (attributes) => ({
          'data-type': 'taskItem',
          'data-checked': attributes.checked ? 'true' : 'false',
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'li[data-type="taskItem"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['li', mergeAttributes(HTMLAttributes), 0];
  },
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
      'Shift-Tab': () => this.editor.commands.liftListItem(this.name),
      Tab: () => this.editor.commands.sinkListItem(this.name),
    };
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const li = document.createElement('li');
      li.setAttribute('data-type', 'taskItem');
      li.setAttribute('data-checked', node.attrs.checked ? 'true' : 'false');

      const label = document.createElement('label');
      label.contentEditable = 'false';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = Boolean(node.attrs.checked);
      checkbox.setAttribute('aria-label', 'Toggle checklist item');
      checkbox.addEventListener('mousedown', (event) => event.preventDefault());
      checkbox.addEventListener('change', () => {
        if (typeof getPos !== 'function') return;
        const pos = getPos();
        if (typeof pos !== 'number') return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: checkbox.checked }),
        );
      });
      label.appendChild(checkbox);

      const content = document.createElement('div');
      content.className = 'task-content';

      li.appendChild(label);
      li.appendChild(content);

      return {
        dom: li,
        contentDOM: content,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false;
          node = updatedNode;
          const checked = Boolean(updatedNode.attrs.checked);
          li.setAttribute('data-checked', checked ? 'true' : 'false');
          checkbox.checked = checked;
          return true;
        },
      };
    };
  },
});

export const TaskListNode = Node.create({
  name: 'taskList',
  group: 'block list',
  content: 'taskItem+',
  parseHTML() {
    return [{ tag: 'ul[data-type="taskList"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['ul', mergeAttributes(HTMLAttributes, { 'data-type': 'taskList' }), 0];
  },
  addCommands() {
    return {
      toggleTaskList:
        () =>
        ({ commands }) =>
          commands.toggleList(this.name, 'taskItem'),
    };
  },
});

// ---------------------------------------------------------------------------
// Document outline, find/replace, and writing stats helpers
// ---------------------------------------------------------------------------
export interface HeadingItem {
  pos: number;
  level: number;
  text: string;
}

export function extractHeadings(doc: PmNode): HeadingItem[] {
  const headings: HeadingItem[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const text = node.textContent.trim();
      if (text) {
        headings.push({ pos, level: Number(node.attrs.level || 1), text });
      }
    }
  });
  return headings;
}

export interface TextMatch {
  from: number;
  to: number;
}

export function findMatches(doc: PmNode, query: string, caseSensitive: boolean): TextMatch[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: TextMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const haystack = caseSensitive ? node.text : node.text.toLowerCase();
    let offset = 0;
    while (offset <= haystack.length - needle.length) {
      const found = haystack.indexOf(needle, offset);
      if (found === -1) break;
      matches.push({ from: pos + found, to: pos + found + query.length });
      offset = found + Math.max(1, needle.length);
    }
  });
  return matches;
}

export function transformSelectionCase(editor: Editor, mode: 'upper' | 'lower' | 'title'): boolean {
  const { from, to } = editor.state.selection;
  if (from === to) return false;
  const selected = editor.state.doc.textBetween(from, to, '\n');
  if (!selected) return false;
  const next =
    mode === 'upper'
      ? selected.toUpperCase()
      : mode === 'lower'
        ? selected.toLowerCase()
        : selected.replace(/\b\w+/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  editor.chain().focus().insertContentAt({ from, to }, next).setTextSelection({ from, to: from + next.length }).run();
  return true;
}

export interface WritingStats {
  words: number;
  characters: number;
  paragraphs: number;
  sentences: number;
  readingMinutes: number;
  speakingMinutes: number;
  avgWordsPerSentence: number;
}

export function computeWritingStats(text: string): WritingStats {
  const trimmed = text.trim();
  const wordsList = trimmed ? trimmed.split(/\s+/) : [];
  const words = wordsList.length;
  const characters = text.length;
  const paragraphs = trimmed ? trimmed.split(/\n\s*\n+/).filter(Boolean).length : 0;
  const sentences = trimmed ? trimmed.split(/[.!?]+(?:\s|$)/).filter((s) => s.trim().length > 0).length : 0;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 225));
  const speakingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 135));
  const avgWordsPerSentence = sentences > 0 ? Math.round((words / sentences) * 10) / 10 : 0;
  return { words, characters, paragraphs, sentences, readingMinutes, speakingMinutes, avgWordsPerSentence };
}
