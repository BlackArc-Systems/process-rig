import React, { useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { Bold, Code, Italic, Link, List, ListChecks, ListOrdered, SquareCode, Table } from "lucide-react";
import { extensions, openForEditing } from "./editor-schema";
import "./rich-editor.css";

function Tool({ label, active, onClick, children }) {
  return <button type="button" className="icon-button" aria-label={label} title={label} aria-pressed={active}
    onMouseDown={event => event.preventDefault()} onClick={onClick}>{children}</button>;
}

function Toolbar({ editor }) {
  const [address, setAddress] = useState(null);
  const on = useEditorState({ editor, selector: ({ editor: current }) => ({
    level: current.isActive("heading") ? current.getAttributes("heading").level : 0,
    ...Object.fromEntries(["bold", "italic", "code", "link", "bulletList", "orderedList", "taskList", "codeBlock", "table"].map(name => [name, current.isActive(name)])),
  }) });
  const run = change => change(editor.chain().focus()).run();

  function setLink() {
    const href = address.trim();
    run(chain => !href ? chain.extendMarkRange("link").unsetLink()
      : editor.state.selection.empty && !on.link ? chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
        : chain.extendMarkRange("link").setLink({ href }));
    setAddress(null);
  }

  return <div className="ar-tools" role="toolbar" aria-label="Formatting">
    <select aria-label="Text style" value={on.level} onChange={event => {
      const level = Number(event.target.value);
      run(chain => level ? chain.setHeading({ level }) : chain.setParagraph());
    }}>
      <option value={0}>Text</option>
      {[1, 2, 3, 4, 5, 6].map(level => <option key={level} value={level}>Heading {level}</option>)}
    </select>
    <Tool label="Bold" active={on.bold} onClick={() => run(chain => chain.toggleBold())}><Bold size={16}/></Tool>
    <Tool label="Italic" active={on.italic} onClick={() => run(chain => chain.toggleItalic())}><Italic size={16}/></Tool>
    <Tool label="Bulleted list" active={on.bulletList} onClick={() => run(chain => chain.toggleBulletList())}><List size={16}/></Tool>
    <Tool label="Numbered list" active={on.orderedList} onClick={() => run(chain => chain.toggleOrderedList())}><ListOrdered size={16}/></Tool>
    <Tool label="Checklist" active={on.taskList} onClick={() => run(chain => chain.toggleTaskList())}><ListChecks size={16}/></Tool>
    <Tool label="Link" active={on.link} onClick={() => setAddress(address === null ? editor.getAttributes("link").href ?? "" : null)}><Link size={16}/></Tool>
    <Tool label="Code" active={on.code} onClick={() => run(chain => chain.toggleCode())}><Code size={16}/></Tool>
    <Tool label="Code block" active={on.codeBlock} onClick={() => run(chain => chain.toggleCodeBlock())}><SquareCode size={16}/></Tool>
    {!on.table ? <Tool label="Table" onClick={() => run(chain => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))}><Table size={16}/></Tool>
      : <span className="ar-table-tools">
        <button type="button" onClick={() => run(chain => chain.addRowAfter())}>Add row</button>
        <button type="button" onClick={() => run(chain => chain.addColumnAfter())}>Add column</button>
        <button type="button" onClick={() => run(chain => chain.deleteRow())}>Delete row</button>
        <button type="button" onClick={() => run(chain => chain.deleteColumn())}>Delete column</button>
      </span>}
    {address !== null && <span className="ar-link-field">
      <input autoFocus aria-label="Link address" placeholder="Link address" value={address} onChange={event => setAddress(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); setLink(); } }}/>
      <button type="button" className="secondary" onClick={setLink}>{address.trim() ? "Set link" : "Remove link"}</button>
    </span>}
  </div>;
}

export default function RichEditor({ text, onChange, disabled, label }) {
  const [opened] = useState(() => openForEditing(text));
  const editor = useEditor({
    extensions, content: opened.doc, autofocus: "start",
    editorProps: { attributes: { class: "rich", role: "textbox", "aria-multiline": "true", "aria-label": label, spellcheck: "false" } },
    onUpdate: ({ editor: current }) => onChange(opened.write(current.getJSON())),
  });
  if (editor && editor.isEditable === Boolean(disabled)) editor.setEditable(!disabled, false);
  return <div className="ar-rich">{editor && <Toolbar editor={editor}/>}<EditorContent editor={editor}/></div>;
}
