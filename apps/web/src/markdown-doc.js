// Markdown to an editor document and back. A block that did not change goes back as its own source text, and a changed
// block is written again around the parts of it that did not change. Every rewrite is parsed again to prove its meaning.
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

const parse = text => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
const frontMatter = /^---[ \t]*\n[\w-]+:[^]*?\n---[ \t]*(?=\n|$)/;
const itemStart = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|(?=\n)|$)/;
const checkbox = /^\[[ \txX]\]([ \t]+|(?=\n)|$)/;
const lists = { bulletList: "listItem", taskList: "taskItem", orderedList: "listItem" };
const markOrder = ["link", "bold", "italic", "strike", "code"];
const markOf = { strong: "bold", emphasis: "italic", delete: "strike", inlineCode: "code", link: "link" };
const lineBreak = /^<br\s*\/?>$/i;

class SourceOnly extends Error {}

const paragraph = (content = []) => ({ type: "paragraph", ...(content.length && { content }) });
const sourceBlock = text => ({ type: "sourceBlock", ...(text && { content: [{ type: "text", text }] }) });
const plainText = node => (node.content ?? []).map(({ text }) => text ?? "\n").join("");

/* ---- Inline content ---- */

function textNodes(value, marks) {
  return value.split(/(\r?\n)/).filter(Boolean).map(part => ({
    ...(/^\r?\n$/.test(part) ? { type: "softBreak" } : { type: "text", text: part }), ...(marks.length && { marks }),
  }));
}

function inlineNodes(node, inCell, marks = []) {
  if (node.type === "text") return textNodes(node.value, marks);
  if (node.type === "break" || (node.type === "html" && inCell && lineBreak.test(node.value))) return [{ type: "hardBreak", ...(marks.length && { marks }) }];
  if (node.type === "html") return textNodes(node.value, marks);
  const type = markOf[node.type];
  if (!type) throw new SourceOnly();
  const inner = [...marks, { type, ...(type === "link" && { attrs: { href: node.url, title: node.title ?? null } }) }];
  return type === "code" ? [{ type: "text", text: node.value, marks: inner }] : node.children.flatMap(child => inlineNodes(child, inCell, inner));
}

const inlineContent = (node, inCell) => node.children.flatMap(child => inlineNodes(child, inCell));

const isAddress = (text, href) => [href, href.replace(/^https?:\/\//, ""), href.replace(/^mailto:/, "")].includes(text) &&
  (text !== href.replace(/^https?:\/\//, "") || text === href || text.startsWith("www."));

/** The meaning of inline content: runs of { text, marks } and { br }, without spaces that Markdown cannot hold. */
function runsOf(content = [], oneLine = false) {
  let runs = content.map(node => {
    const marks = (node.marks ?? []).filter(({ type }) => markOrder.includes(type))
      .map(({ type, attrs }) => type === "link" ? { type, href: attrs?.href ?? "", title: attrs?.title || null } : { type })
      .sort((left, right) => markOrder.indexOf(left.type) - markOrder.indexOf(right.type));
    if (node.type === "hardBreak") return oneLine === "heading" ? { text: " ", marks: [] } : { br: true, marks: [] };
    const code = marks.at(-1)?.type === "code";
    const text = node.type === "softBreak" ? "\n" : node.text ?? "";
    return { text: oneLine || code ? text.replace(/\n/g, " ") : text, marks };
  });
  // Emphasis cannot start or end with a space, so the space moves outside.
  for (const type of ["bold", "italic", "strike", "link"]) {
    const has = run => run?.marks.some(mark => mark.type === type);
    const same = (left, right) => has(left) && has(right) && (type !== "link" || JSON.stringify(left.marks[0]) === JSON.stringify(right.marks[0]));
    const bare = run => ({ ...run, marks: run.marks.filter(mark => mark.type !== type) });
    const split = [];
    runs.forEach((run, index) => {
      if (!has(run) || run.br || run.marks.at(-1).type === "code") { split.push(run); return; }
      const start = same(runs[index - 1], run) ? "" : /^\s*/.exec(run.text)[0];
      const rest = run.text.slice(start.length);
      const end = same(run, runs[index + 1]) ? "" : /\s*$/.exec(rest)[0];
      split.push(bare({ ...run, text: start }), { ...run, text: rest.slice(0, rest.length - end.length) }, bare({ ...run, text: end }));
    });
    runs = split.filter(({ br, text }) => br || text);
  }
  const merged = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last && !run.br && !last.br && JSON.stringify(last.marks) === JSON.stringify(run.marks)) last.text += run.text;
    else merged.push({ ...run });
  }
  const shown = merged.map(run => run.marks[0]?.type === "link" && !run.marks[0].title && isAddress(run.text, run.marks[0].href)
    ? { ...run, marks: run.marks.slice(1) } : run);
  const result = [];
  for (const run of shown) {
    const last = result.at(-1);
    if (last && !run.br && !last.br && JSON.stringify(last.marks) === JSON.stringify(run.marks)) last.text += run.text;
    else result.push({ ...run });
  }
  for (const run of result) if (!run.br && run.marks.at(-1)?.type !== "code") run.text = run.text.replace(/[ \t]*\n[ \t]*/g, "\n");
  while (result.length && (result.at(-1).br || !result.at(-1).text.trim())) result.pop();
  while (result.length && !result[0].br && !result[0].text.trim()) result.shift();
  if (result.length) {
    const first = result[0], last = result.at(-1);
    if (!first.br && first.marks.at(-1)?.type !== "code") first.text = first.text.trimStart();
    if (last.marks.at(-1)?.type !== "code") last.text = last.text.trimEnd();
  }
  return result;
}

function escapeText(text) {
  return text.replace(/[\\`*_[\]<~]|&(?=#?\w+;)/g, "\\$&")
    .replace(/(^|\n)([ \t]*)(?:([-+#>=|])|(\d+)([.)]))/g, (_, line, space, sign, number, dot) => line + space + (sign ? "\\" + sign : number + "\\" + dot));
}

function writeCode(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length));
  const fence = "`".repeat(longest + 1);
  const space = /^`|`$|^ .*[^ ].* $/s.test(text) ? " " : "";
  return fence + space + text + space + fence;
}

function writeRuns(runs, style) {
  let output = "";
  for (let index = 0; index < runs.length;) {
    const run = runs[index];
    if (!run.marks.length) {
      output += run.br ? style.cell ? "<br>" : "\\\n" : style.escape ? escapeText(run.text) : run.text;
      index += 1;
      continue;
    }
    // The mark that covers the most of what follows goes outside.
    const reach = mark => {
      let end = index;
      while (runs[end]?.marks.some(other => JSON.stringify(other) === JSON.stringify(mark))) end += 1;
      return end;
    };
    const mark = run.marks.reduce((best, other) => reach(other) > reach(best) ? other : best);
    const end = reach(mark);
    const inside = runs.slice(index, end).map(item => ({ ...item, marks: item.marks.filter(({ type }) => type !== mark.type) }));
    if (mark.type === "code") output += writeCode(inside.map(({ text }) => text).join(""));
    else if (mark.type === "link") {
      const target = /[\s()<>]/.test(mark.href) || !mark.href ? "<" + mark.href.replace(/[<>\n]/g, encodeURIComponent) + ">" : mark.href;
      output += "[" + writeRuns(inside, style) + "](" + target + (mark.title ? ' "' + mark.title.replace(/["\\]/g, "\\$&") + '"' : "") + ")";
    } else {
      const sign = { bold: "**", italic: style.underscore ? "_" : "*", strike: "~~" }[mark.type];
      output += sign + writeRuns(inside, style) + sign;
    }
    index = end;
  }
  return output;
}

/** Source text cut into units with the text each one shows, or null when they do not line up. */
function sourceUnits(raw, text) {
  const units = [];
  for (const [unit] of raw.matchAll(/\\[!-/:-@[-`{-~]|&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|[ \t]*\n[ \t]*|[^]/gi)) {
    const shown = unit.length === 1 ? unit : unit[0] === "\\" ? unit[1] : unit[0] === "&" ? parse(unit).children[0]?.children?.[0]?.value : "\n";
    units.push({ unit, shown });
  }
  return units.map(({ shown }) => shown).join("") === text ? units : null;
}

/** New text around the start and the end that the old source already had. */
function spliceText(text, old, write) {
  const units = old && sourceUnits(old.raw, old.runs.map(run => run.text).join(""));
  if (!units) return write(text);
  let start = 0, from = 0, end = units.length, to = text.length;
  while (start < end && text.startsWith(units[start].shown, from)) from += units[start++].shown.length;
  while (end > start && to - units[end - 1].shown.length >= from && text.slice(0, to).endsWith(units[end - 1].shown)) to -= units[--end].shown.length;
  const source = list => list.map(({ unit }) => unit).join("");
  return source(units.slice(0, start)) + write(text.slice(from, to)) + source(units.slice(end));
}

/** New text for a marked part keeps the signs that the source used, such as __ for bold. */
function textInside(old, next) {
  if (old?.runs.length !== 1 || next.runs.length !== 1 || JSON.stringify(old.runs[0].marks) !== JSON.stringify(next.runs[0].marks)) return null;
  const parts = old.raw.split(old.runs[0].text);
  return parts.length === 2 ? { before: parts[0], text: next.runs[0].text, after: parts[1] } : null;
}

/** Pieces of the old source: plain text together, and each marked part on its own. */
function oldPieces(node, text, inCell) {
  const pieces = [];
  for (const child of node.children) {
    const runs = runsOf([{ type: "text", text: "." }, ...inlineNodes(child, inCell), { type: "text", text: "." }]);
    // The dots keep the outer spaces of this child while its runs are worked out.
    if (runs[0].marks.length === 0 && runs[0].text === ".") runs.shift(); else runs[0].text = runs[0].text.slice(1);
    if (runs.at(-1).text === ".") runs.pop(); else runs.at(-1).text = runs.at(-1).text.slice(0, -1);
    const plain = runs.every(({ br, marks }) => !br && !marks.length);
    const { start, end } = child.position;
    const last = pieces.at(-1);
    if (plain && last?.plain) Object.assign(last, { runs: runsJoined(last.runs, runs), end: end.offset });
    else pieces.push({ plain, runs, start: start.offset, end: end.offset });
  }
  return pieces.map(piece => ({ ...piece, raw: text.slice(piece.start, piece.end), key: JSON.stringify(piece.runs) }));
}

const runsJoined = (left, right) => [{ text: [...left, ...right].map(({ text }) => text).join(""), marks: [] }];

function newPieces(runs) {
  const pieces = [];
  for (let index = 0; index < runs.length;) {
    const start = index++;
    const { marks } = runs[start];
    if (marks.length) while (runs[index]?.marks.some(mark => marks.some(other => JSON.stringify(other) === JSON.stringify(mark)))) index += 1;
    const part = runs.slice(start, index);
    pieces.push({ plain: !marks.length && !runs[start].br, runs: part, key: JSON.stringify(part) });
  }
  return pieces;
}

const probes = {
  paragraph: text => { const { children } = parse(text); return children.length === 1 && children[0].type === "paragraph" && children[0]; },
  heading: text => { const { children } = parse("# " + text); return children.length === 1 && children[0]; },
  cell: text => { const { children } = parse("| a |\n| - |\n| " + text + " |"); return children.length === 1 && children[0].children?.[1]?.children.length === 1 && children[0].children[1].children[0]; },
};

const oneLine = place => place === "paragraph" ? false : place;

/** Inline source for new content. The first form that reads back with the same meaning wins. */
function writeInline(content, place, pieces = []) {
  const runs = runsOf(content, oneLine(place));
  const wanted = JSON.stringify(runs);
  const cell = place === "cell";
  const bars = text => cell ? text.replace(/\\?\|/g, "\\|") : text;
  const fresh = style => bars(writeRuns(runs, { cell, ...style }));
  const around = style => {
    const next = newPieces(runs);
    return align(pieces, next, (left, right) => left.plain === right.plain).map(({ old, same }, index) => {
      if (same) return pieces[old].raw;
      const write = text => bars(style.escape ? escapeText(text) : text);
      const inside = !style.escape && !next[index].plain && textInside(pieces[old], next[index]);
      if (inside) return inside.before + write(inside.text) + inside.after;
      return next[index].plain ? spliceText(next[index].runs[0].text, pieces[old], write) : bars(writeRuns(next[index].runs, { cell, ...style }));
    }).join("");
  };
  const forms = [() => around({}), () => around({ escape: true }), () => fresh({ escape: true }), () => fresh({ escape: true, underscore: true })];
  let output;
  for (const form of forms) {
    output = form();
    const node = !runs.length ? null : probes[place](output);
    if (!runs.length) return "";
    try { if (node && JSON.stringify(runsOf(inlineContent(node, cell), oneLine(place))) === wanted) return output; } catch { /* This form reads as something else. */ }
  }
  return output;
}

/* ---- Comparing ---- */

/** For each new entry, the old entry it came from: the same one, or a changed one that can lend its style. */
function align(old, next, canPair = (left, right) => left.type === right.type) {
  const result = next.map(() => ({ old: -1, same: false }));
  let start = 0, oldEnd = old.length, nextEnd = next.length;
  while (start < oldEnd && start < nextEnd && old[start].key === next[start].key) { result[start] = { old: start, same: true }; start += 1; }
  while (oldEnd > start && nextEnd > start && old[oldEnd - 1].key === next[nextEnd - 1].key) result[--nextEnd] = { old: --oldEnd, same: true };
  const rows = oldEnd - start, columns = nextEnd - start;
  const longest = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let row = rows - 1; row >= 0; row--) {
    for (let column = columns - 1; column >= 0; column--) {
      longest[row][column] = old[start + row].key === next[start + column].key ? longest[row + 1][column + 1] + 1
        : Math.max(longest[row + 1][column], longest[row][column + 1]);
    }
  }
  let row = 0, column = 0, freeOld = [], freeNext = [];
  const pair = () => {
    for (const index of freeNext) {
      const found = freeOld.findIndex(item => canPair(old[item], next[index]));
      if (found >= 0) { result[index] = { old: freeOld[found], same: false }; freeOld = freeOld.slice(found + 1); }
    }
    freeOld = []; freeNext = [];
  };
  while (row < rows || column < columns) {
    if (row < rows && column < columns && old[start + row].key === next[start + column].key) {
      pair();
      result[start + column++] = { old: start + row++, same: true };
    } else if (column >= columns || (row < rows && longest[row + 1][column] >= longest[row][column + 1])) freeOld.push(start + row++);
    else freeNext.push(start + column++);
  }
  pair();
  return result;
}

const isEmpty = node => ["paragraph", "sourceBlock"].includes(node.type) && !(node.type === "paragraph" ? runsOf(node.content).length : plainText(node).trim());
const filled = nodes => (nodes ?? []).filter(node => !isEmpty(node) && !(node.type in lists && !itemsOf(node).length));
const itemsOf = list => (list.content ?? []).filter(item => list.type !== "taskList" || filled(item.content).length);

const tableRows = table => (table.content ?? []).map((row, index) => {
  const cells = (row.content ?? []).map(cell => runsOf(cell.content?.flatMap((block, at) => [...(at ? [{ type: "hardBreak" }] : []), ...(block.content ?? [])]), "cell"));
  while (index && cells.length && !cells.at(-1).length) cells.pop();
  return cells;
});
const tableAligns = table => (table.content?.[0]?.content ?? []).map(cell => cell.attrs?.align ?? null);

function meaning(node, shape) {
  switch (node.type) {
    case "paragraph": return ["p", runsOf(node.content)];
    case "heading": return ["h", node.attrs.level, runsOf(node.content, "heading")];
    case "codeBlock": return ["code", node.attrs?.language || "", plainText(node)];
    case "horizontalRule": return ["hr"];
    case "blockquote": return ["quote", meanings(node.content, shape)];
    case "bulletList": return ["ul", ...itemsOf(node).map(item => meanings(item.content, shape))];
    case "taskList": return ["tasks", ...itemsOf(node).map(item => [Boolean(item.attrs?.checked), meanings(item.content, shape)])];
    case "orderedList": return ["ol", node.attrs?.start ?? 1, ...itemsOf(node).map(item => meanings(item.content, shape))];
    case "table": return ["table", tableAligns(node), tableRows(node)];
    default: return shape ? ["source"] : ["source", plainText(node)];
  }
}

function meanings(nodes, shape) {
  const result = [];
  for (const node of filled(nodes)) {
    const next = meaning(node, shape);
    // Two lists of one kind with nothing between them are one list in Markdown.
    if (["ul", "tasks", "ol"].includes(next[0]) && result.at(-1)?.[0] === next[0]) result.at(-1).push(...next.slice(next[0] === "ol" ? 2 : 1));
    else result.push(next);
  }
  return result;
}

const keyOf = node => JSON.stringify(meaning(node));
const sameMeaning = (left, right, shape) => JSON.stringify(meanings(left, shape)) === JSON.stringify(meanings(right, shape));

/* ---- Reading ---- */

/** The document as the parser sees it, to check the block by block reading against. */
function plainNode(node) {
  const children = () => node.children.map(plainNode);
  try {
    if (node.type === "paragraph") return [paragraph(inlineContent(node))];
    if (node.type === "heading") return [{ type: "heading", attrs: { level: node.depth }, content: inlineContent(node) }];
    if (node.type === "blockquote") return [{ type: "blockquote", content: children().flat() }];
    if (node.type === "list" && !(node.ordered && node.children.some(({ checked }) => checked !== null))) {
      return node.children.map(item => ({ type: node.ordered ? "orderedList" : item.checked === null ? "bulletList" : "taskList", attrs: { start: node.start },
        content: [{ type: "item", attrs: { checked: item.checked }, content: item.children.flatMap(plainNode) }] }));
    }
    if (node.type === "thematicBreak") return [{ type: "horizontalRule" }];
    if (node.type === "code") return [{ type: "codeBlock", attrs: { language: node.lang }, content: [{ text: node.value }] }];
    if (node.type === "table") return [readTable(node)];
  } catch (error) { if (!(error instanceof SourceOnly)) throw error; }
  return [sourceBlock("-")];
}

function readTable(node) {
  const width = node.children[0].children.length;
  return { type: "table", content: node.children.map((row, index) => ({ type: "tableRow",
    content: Array.from({ length: width }, (_, column) => ({ type: index ? "tableCell" : "tableHeader", attrs: { align: node.align?.[column] ?? null },
      content: [paragraph(row.children[column] ? inlineContent(row.children[column], true) : [])] })) })) };
}

const columnsOf = text => { let column = 0; for (const sign of text) column += sign === "\t" ? 4 - column % 4 : 1; return column; };

function dedent(text, width) {
  return text.split("\n").map((line, index) => {
    if (!index || !line.trim()) return index ? line.slice(width) : line;
    const space = /^[ \t]*/.exec(line)[0];
    const columns = columnsOf(space);
    return space.includes("\t") ? " ".repeat(Math.max(0, columns - width)) + line.slice(space.length) : line.slice(Math.min(width, space.length));
  }).join("\n");
}

const indent = (text, width) => text.split("\n").map((line, index) => index && line ? " ".repeat(width) + line : line).join("\n");

function lineStart(text, offset) {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  return text.slice(start, offset).trim() ? offset : start;
}

function readItem(raw, checked) {
  const [, lead, sign, space] = itemStart.exec(raw) ?? [];
  if (sign === undefined) throw new SourceOnly();
  const gap = columnsOf(lead + sign + space) - columnsOf(lead + sign) > 4 ? " " : space;
  const width = gap ? columnsOf(lead + sign + gap) : columnsOf(lead + sign) + 1;
  let body = dedent(raw.slice((lead + sign + gap).length), width);
  const check = checked === null ? "" : checkbox.exec(body)?.[0];
  if (check === undefined) throw new SourceOnly();
  body = body.slice(check.length);
  const inner = readBlocks(body);
  const content = inner.blocks.map(({ node }) => node);
  if (content[0]?.type !== "paragraph") content.unshift(paragraph());
  return { raw, lead, sign, gap, check, inner,
    node: { type: checked === null ? "listItem" : "taskItem", ...(checked !== null && { attrs: { checked } }), content } };
}

function readList(node, text) {
  if (node.ordered && node.children.some(({ checked }) => checked !== null)) throw new SourceOnly();
  const items = node.children.map(child => {
    const start = lineStart(text, child.position.start.offset);
    return { ...readItem(text.slice(start, child.position.end.offset), child.checked ?? null), start, end: child.position.end.offset };
  });
  if (!sameMeaning(plainNode(node), items.map(item => ({ type: node.ordered ? "orderedList" : item.node.type === "taskItem" ? "taskList" : "bulletList",
    attrs: { start: node.start }, content: [item.node] })), true)) throw new SourceOnly();
  // A list with checkboxes and plain bullets shows as separate lists, and goes back as one.
  const parts = [];
  for (const item of items) {
    const type = node.ordered ? "orderedList" : item.node.type === "taskItem" ? "taskList" : "bulletList";
    if (parts.at(-1)?.type === type) parts.at(-1).items.push(item);
    else parts.push({ type, items: [item] });
  }
  return parts.map(({ type, items: own }) => ({
    start: own[0].start, end: own.at(-1).end,
    items: own.map((item, index) => ({ ...item, type: item.node.type, key: JSON.stringify(meaning({ type, content: [item.node] })),
      gapAfter: own[index + 1] ? text.slice(item.end, own[index + 1].start) : "\n" })),
    node: { type, ...(type === "orderedList" && { attrs: { start: node.start ?? 1 } }), content: own.map(item => item.node) },
  }));
}

function readQuote(node, text) {
  const inner = readBlocks(text.replace(/^[ \t]{0,3}> ?/gm, ""));
  const result = { type: "blockquote", content: inner.blocks.map(block => block.node) };
  if (!result.content.length || !sameMeaning(plainNode(node), [result], true)) throw new SourceOnly();
  return { inner, node: result };
}

function readBlock(node, text) {
  const start = lineStart(text, node.position.start.offset);
  const end = node.position.end.offset;
  const raw = text.slice(start, end);
  try {
    switch (node.type) {
      case "paragraph": return [{ start, end, pieces: oldPieces(node, text), node: paragraph(inlineContent(node)) }];
      case "heading": return [{ start, end, pieces: oldPieces(node, text),
        signs: node.children.length ? [text.slice(start, node.children[0].position.start.offset), text.slice(node.children.at(-1).position.end.offset, end)] : null,
        node: { type: "heading", attrs: { level: node.depth }, content: inlineContent(node) } }];
      case "thematicBreak": return [{ start, end, node: { type: "horizontalRule" } }];
      case "code": return [{ start, end, fence: /^[ \t]*(`{3,}|~{3,})([^\n]*)/.exec(raw),
        node: { type: "codeBlock", attrs: { language: node.lang ?? null }, ...(node.value && { content: [{ type: "text", text: node.value }] }) } }];
      case "blockquote": return [{ start, end, ...readQuote(node, raw) }];
      case "list": return readList(node, text);
      case "table": return [{ start, end, node: readTable(node), rows: node.children.map(row => ({
        line: text.slice(row.position.start.offset, row.position.end.offset),
        cells: row.children.map(cell => {
          const from = cell.position.start.offset, to = cell.position.end.offset;
          const first = cell.children[0]?.position.start.offset, last = cell.children.at(-1)?.position.end.offset;
          return { raw: text.slice(from, to), before: text.slice(from, first), after: text.slice(last, to), empty: first === undefined, pieces: oldPieces(cell, text, true) };
        }),
      })) }];
    }
  } catch (error) { if (!(error instanceof SourceOnly)) throw error; }
  return [{ start, end, node: sourceBlock(raw) }];
}

function readBlocks(text, top = false) {
  const matter = top ? frontMatter.exec(text)?.[0] : undefined;
  const offset = matter?.length ?? 0;
  const rest = text.slice(offset);
  const blocks = [...(matter ? [{ start: 0, end: offset, node: sourceBlock(matter) }] : []),
    ...parse(rest).children.flatMap(node => readBlock(node, rest)).map(block => ({ ...block, start: block.start + offset, end: block.end + offset }))]
    .map(block => ({ ...block, type: block.node.type, raw: text.slice(block.start, block.end), key: keyOf(block.node) }));
  return { text, blocks };
}

/* ---- Writing ---- */

const leadOf = text => /^[ \t]*/.exec(text)[0];

function writeItems(list, old) {
  const next = itemsOf(list).map(node => ({ node, type: node.type, key: JSON.stringify(meaning({ type: list.type, content: [node] })) }));
  const items = old?.items ?? [];
  const model = items[0];
  const start = list.attrs?.start ?? 1;
  const numbers = items.map(({ sign }) => parseInt(sign, 10));
  const counts = !(numbers.length > 1 && numbers.every(number => number === numbers[0]));
  const loose = items.length > 1 && items.slice(0, -1).every(({ gapAfter }) => /\n[ \t]*\n/.test(gapAfter));
  const pairs = align(items, next);
  let output = "";
  pairs.forEach(({ old: from, same }, index) => {
    const item = items[from];
    const style = item ?? model ?? { lead: "", sign: list.type === "orderedList" ? "1." : "-", gap: " " };
    const sign = list.type === "orderedList" ? (counts ? start + index : start) + style.sign.at(-1) : style.sign;
    if (same && (sign === item.sign || sign.length === item.sign.length)) output += item.raw.replace(item.sign, sign);
    else {
      const { node } = next[index];
      const marker = style.lead + sign + (style.gap || " ");
      const done = node.attrs?.checked ? "x" : " ";
      const check = list.type !== "taskList" ? "" : !item?.check ? "[" + done + "] "
        : Boolean(item.node.attrs?.checked) === Boolean(node.attrs?.checked) ? item.check : "[" + done + "]" + item.check.slice(3);
      let body = writeBlocks(node.content, item?.inner, true);
      if (list.type === "bulletList" && checkbox.test(body)) body = "\\" + body;
      output += (marker + check + indent(body, columnsOf(marker))).replace(/[ \t]+$/, "");
    }
    if (index < pairs.length - 1) output += from >= 0 && pairs[index + 1].old === from + 1 ? item.gapAfter : loose ? "\n\n" : "\n";
  });
  return output;
}

function writeTable(table, old) {
  const rows = tableRows(table);
  const aligns = tableAligns(table);
  const width = aligns.length;
  const next = rows.map(cells => ({ key: JSON.stringify(cells) }));
  const oldRuns = old ? tableRows(old.node) : [];
  const sameColumns = old && oldRuns[0].length === width;
  const pairs = align(oldRuns.map(cells => ({ key: JSON.stringify(cells) })), next, () => true);
  const lines = old?.raw.split("\n") ?? [];
  const output = rows.map((cells, index) => {
    const { old: from, same } = pairs[index];
    const row = old?.rows[from];
    if (same && sameColumns) return lines[from ? from + 1 : 0];
    const content = Array.from({ length: width }, (_, column) => table.content[index].content[column]?.content?.[0]?.content ?? []);
    if (row && sameColumns && row.cells.length === width && row.cells.map(({ raw }) => raw).join("") === row.line) {
      return leadOf(lines[from ? from + 1 : 0]) + content.map((inline, column) => {
        const cell = row.cells[column];
        if (JSON.stringify(cells[column] ?? []) === JSON.stringify(oldRuns[from][column] ?? [])) return cell.raw;
        const text = writeInline(inline, "cell", cell.pieces);
        return cell.empty ? (column || cell.raw.startsWith("|") ? "| " : "") + text + (cell.raw.length > 1 && cell.raw.endsWith("|") ? " |" : " ") : cell.before + text + cell.after;
      }).join("");
    }
    return "| " + content.map(inline => writeInline(inline, "cell")).join(" | ") + " |";
  });
  const rule = sameColumns && JSON.stringify(tableAligns(old.node)) === JSON.stringify(aligns) ? lines[1]
    : "| " + aligns.map(side => ({ left: ":---", right: "---:", center: ":---:" }[side] ?? "---")).join(" | ") + " |";
  return [output[0], rule, ...output.slice(1)].join("\n");
}

function writeNode(node, old) {
  switch (node.type) {
    case "paragraph": return (old ? leadOf(old.raw) : "") + writeInline(node.content, "paragraph", old?.pieces);
    case "heading": {
      const [before, after] = (old?.node.attrs.level === node.attrs.level && old.signs) || ["#".repeat(node.attrs.level) + " ", ""];
      return (before + writeInline(node.content, "heading", old?.pieces) + after).trimEnd();
    }
    case "horizontalRule": return "---";
    case "blockquote": return writeBlocks(node.content, old?.inner).split("\n").map(line => line ? "> " + line : ">").join("\n");
    case "codeBlock": {
      const text = plainText(node);
      const longest = Math.max(2, ...[...text.matchAll(/^[ \t]*([`~]{3,})/gm)].map(([, ticks]) => ticks.length));
      const fence = old?.fence && old.fence[1].length > longest ? old.fence[1] : "`".repeat(longest + 1);
      const info = old?.fence && (old.node.attrs.language || "") === (node.attrs?.language || "") ? old.fence[2] : node.attrs?.language || "";
      return fence + info + "\n" + (text ? text + "\n" : "") + fence;
    }
    case "table": return writeTable(node, old);
    case "sourceBlock": return plainText(node);
    default: return writeItems(node, old);
  }
}

function writeBlocks(nodes, old, tight = false) {
  const next = filled(nodes).map(node => ({ node, type: node.type, key: keyOf(node) }));
  const blocks = old?.blocks ?? [];
  const pairs = align(blocks, next);
  let output = "";
  pairs.forEach(({ old: from, same }, index) => {
    const { node } = next[index];
    let text = same ? blocks[from].raw : writeNode(node, blocks[from]);
    if (!same && from >= 0 && node.type !== "sourceBlock" && !sameMeaning(readBlocks(text).blocks.map(block => block.node), [node])) text = writeNode(node);
    output += text;
    const after = next[index + 1];
    if (!after) return;
    const kept = from >= 0 && pairs[index + 1].old === from + 1;
    const joins = after.type in lists && (tight || (node.type in lists && (node.type === "orderedList") === (after.type === "orderedList")));
    output += kept ? old.text.slice(blocks[from].end, blocks[from + 1].start) : joins ? "\n" : "\n\n";
  });
  return output;
}

/** Opens Markdown for the editor. write(doc) returns the text for an edited document. */
export function openMarkdown(source) {
  const windows = source.includes("\r\n") && !/(^|[^\r])\n/.test(source);
  const text = windows ? source.replaceAll("\r\n", "\n") : source;
  const read = readBlocks(text, true);
  const content = read.blocks.map(({ node }) => node);
  const opened = filled(content).map(keyOf).join("\n");
  return {
    doc: { type: "doc", content: content.length ? content : [paragraph()] },
    write(doc) {
      const next = filled(doc.content);
      if (next.map(keyOf).join("\n") === opened) return source;
      const head = text.slice(0, read.blocks[0]?.start ?? 0);
      const tail = read.blocks.length ? text.slice(read.blocks.at(-1).end) : "\n";
      const output = next.length ? head + writeBlocks(next, read) + tail : "";
      return windows ? output.replaceAll("\n", "\r\n") : output;
    },
  };
}
