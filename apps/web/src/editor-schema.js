// What the rich editor can hold. Each part has a form in Markdown, which markdown-doc.js reads and writes.
import { Extension, Node, getSchema } from "@tiptap/core";
import { Code } from "@tiptap/extension-code";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { openMarkdown } from "./markdown-doc.js";

// A line end inside a paragraph. It shows as a space, and the file keeps its line.
const SoftBreak = Node.create({
  name: "softBreak", group: "inline", inline: true, atom: true, selectable: false,
  parseHTML: () => [{ tag: "span[data-soft-break]" }],
  renderHTML: () => ["span", { "data-soft-break": "" }, " "],
  renderText: () => "\n",
});

// Front matter, comments, HTML and anything else with no safe rich form: the source text itself.
const SourceBlock = Node.create({
  name: "sourceBlock", group: "block", content: "text*", marks: "", code: true, defining: true,
  parseHTML: () => [{ tag: "pre[data-source-block]", preserveWhitespace: "full", priority: 60 }],
  renderHTML: () => ["pre", { "data-source-block": "" }, ["code", 0]],
});

// A Markdown table cell is one line, so Enter adds a line break in the cell.
const CellEnter = Extension.create({
  name: "cellEnter", priority: 200,
  addKeyboardShortcuts() {
    return { Enter: ({ editor }) => (editor.isActive("tableCell") || editor.isActive("tableHeader")) && editor.commands.setHardBreak() };
  },
});

export const extensions = [
  // No automatic links: the name SPEC.md would become a web address.
  StarterKit.configure({ underline: false, code: false, link: { openOnClick: false, autolink: false } }),
  Code.extend({ excludes: "" }), TaskList, TaskItem.configure({ nested: true }),
  Table, TableRow, TableHeader.extend({ content: "paragraph" }), TableCell.extend({ content: "paragraph" }),
  SoftBreak, SourceBlock, CellEnter,
];

const schema = getSchema(extensions);

/** Opens Markdown for editing. A file that the editor cannot give back exactly opens as one block of source text. */
export function openForEditing(source) {
  try {
    const opened = openMarkdown(source);
    const doc = schema.nodeFromJSON(opened.doc);
    doc.check();
    if (opened.write(doc.toJSON()) === source) return opened;
  } catch { /* Shown as source text below. */ }
  return {
    doc: { type: "doc", content: [{ type: "sourceBlock", content: [{ type: "text", text: source }] }] },
    write: doc => doc.content.map(node => (node.content ?? []).map(({ text }) => text ?? "\n").join("")).filter(Boolean).join("\n\n"),
  };
}
