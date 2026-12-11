/**
 * The Markdown 7AI answers in, read into a tree that React draws as elements.
 * Like the editorial subset (lib/content/markdown.ts) it never produces an
 * HTML string, so nothing the model writes can become a script; the one
 * exception is mathematics, which KaTeX draws from the formula's text with
 * its own escaping (features/ai/markdown-view.tsx).
 *
 * Supported, because a teacher's answer needs them: headings, paragraphs,
 * lists (nested by indentation, ordered or not, with task boxes), quotes,
 * rules, tables with alignment, fenced code with its language, display maths
 * ($$…$$ and \[…\]) and, inline, `code`, $maths$ and \(maths\), **bold**,
 * *italic*, ~~struck~~ and links.
 *
 * It is read again from the start on every piece of a streamed answer, so it
 * tolerates what is not finished yet: an open code fence or formula runs to
 * the end instead of spilling its text into the paragraphs around it.
 *
 * No imports: the unit tests load it as it is.
 */

export type ChatInline =
  | { type: "text"; value: string }
  | { type: "strong"; children: ChatInline[] }
  | { type: "em"; children: ChatInline[] }
  | { type: "del"; children: ChatInline[] }
  | { type: "code"; value: string }
  | { type: "math"; value: string }
  | { type: "link"; href: string; children: ChatInline[] }
  | { type: "br" };

export type Align = "left" | "center" | "right" | null;

export interface ChatListItem {
  children: ChatInline[];
  /** null: an ordinary item; true or false: a task box, ticked or not. */
  checked: boolean | null;
  sublist: ChatBlock | null;
}

export type ChatBlock =
  | { type: "paragraph"; children: ChatInline[] }
  | { type: "heading"; level: 1 | 2 | 3 | 4; children: ChatInline[] }
  | { type: "list"; ordered: boolean; start: number; items: ChatListItem[] }
  | { type: "quote"; children: ChatBlock[] }
  | { type: "rule" }
  | { type: "code"; lang: string; value: string; open: boolean }
  | { type: "math"; value: string }
  | { type: "table"; align: Align[]; head: ChatInline[][]; rows: ChatInline[][][] };

/* ------------------------------------------------------------------ inline */

export function safeChatHref(raw: string): string | null {
  const href = raw.trim();
  if (/^https?:\/\/[^\s<>"]+$/i.test(href)) return href;
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(href)) return href;
  if (/^\/(?!\/)[^\s\\]*$/.test(href)) return href;
  return null;
}

const ESCAPABLE = "\\`*_{}[]()#+-.!|~$>";

/** Where the run that opened at `from` with `marker` closes, or -1. */
function closing(source: string, from: number, marker: string): number {
  let i = from;
  while (i < source.length) {
    const at = source.indexOf(marker, i);
    if (at < 0) return -1;
    if (source.charAt(at - 1) === "\\") {
      i = at + 1;
      continue;
    }
    return at;
  }
  return -1;
}

function isWordChar(ch: string): boolean {
  return ch !== "" && /[\p{L}\p{N}]/u.test(ch);
}

export function parseChatInline(source: string): ChatInline[] {
  const out: ChatInline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ type: "text", value: text });
    text = "";
  };
  const push = (node: ChatInline) => {
    flush();
    out.push(node);
  };

  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);

    // A backslash keeps the next mark as text, except where it opens \( maths \).
    if (ch === "\\" && next === "(") {
      const end = source.indexOf("\\)", i + 2);
      if (end > i + 2) {
        push({ type: "math", value: source.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }
    if (ch === "\\" && next && ESCAPABLE.includes(next)) {
      text += next;
      i += 2;
      continue;
    }

    if (ch === "\n") {
      push({ type: "br" });
      i += 1;
      continue;
    }

    if (ch === "`") {
      let ticks = 1;
      while (source.charAt(i + ticks) === "`") ticks++;
      const fence = "`".repeat(ticks);
      const end = source.indexOf(fence, i + ticks);
      if (end > i) {
        push({ type: "code", value: source.slice(i + ticks, end).replace(/^ ([\s\S]*) $/, "$1") });
        i = end + ticks;
        continue;
      }
      text += fence;
      i += ticks;
      continue;
    }

    // $x$ is maths when it hugs its content and is not a price ($5 and $10).
    if (ch === "$" && next !== "$") {
      const end = closing(source, i + 1, "$");
      if (
        end > i + 1 &&
        !/\s/.test(source.charAt(i + 1)) &&
        !/\s/.test(source.charAt(end - 1)) &&
        !/\d/.test(source.charAt(end + 1)) &&
        !source.slice(i + 1, end).includes("\n\n")
      ) {
        push({ type: "math", value: source.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === "$" && next === "$") {
      const end = source.indexOf("$$", i + 2);
      if (end > i + 2) {
        push({ type: "math", value: source.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }

    if (ch === "[") {
      const close = closing(source, i + 1, "]");
      if (close > i && source.charAt(close + 1) === "(") {
        const end = source.indexOf(")", close + 2);
        if (end > close) {
          const href = safeChatHref(source.slice(close + 2, end));
          const label = parseChatInline(source.slice(i + 1, close));
          if (href) push({ type: "link", href, children: label });
          else {
            flush();
            out.push(...label);
          }
          i = end + 1;
          continue;
        }
      }
    }

    if ((ch === "h" || ch === "H") && /^https?:\/\//i.test(source.slice(i, i + 8)) && !isWordChar(source.charAt(i - 1))) {
      const match = /^https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]/i.exec(source.slice(i));
      if (match) {
        const href = safeChatHref((match[0] ?? ""));
        if (href) {
          push({ type: "link", href, children: [{ type: "text", value: (match[0] ?? "") }] });
          i += (match[0] ?? "").length;
          continue;
        }
      }
    }

    if ((ch === "*" || ch === "_") && next === ch) {
      const marker = ch + ch;
      const end = closing(source, i + 2, marker);
      if (end > i + 2 && !/\s/.test(source.charAt(i + 2)) && (ch === "*" || !isWordChar(source.charAt(i - 1)))) {
        push({ type: "strong", children: parseChatInline(source.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === "~" && next === "~") {
      const end = closing(source, i + 2, "~~");
      if (end > i + 2) {
        push({ type: "del", children: parseChatInline(source.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if ((ch === "*" || ch === "_") && next !== ch && next && !/\s/.test(next)) {
      // An underscore inside a word (snake_case) is a letter, not emphasis.
      if (ch === "*" || !isWordChar(source.charAt(i - 1))) {
        let end = closing(source, i + 1, ch);
        while (end > 0 && source.charAt(end + 1) === ch) end = closing(source, end + 2, ch);
        if (end > i + 1 && !/\s/.test(source.charAt(end - 1)) && (ch === "*" || !isWordChar(source.charAt(end + 1)))) {
          push({ type: "em", children: parseChatInline(source.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }

    text += ch;
    i += 1;
  }
  flush();
  return out;
}

/* ------------------------------------------------------------------ blocks */

function ln(lines: string[], n: number): string {
  return lines[n] ?? "";
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w#+.-]*)[^\n]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row.charAt(i);
    if (ch === "\\" && row.charAt(i + 1) === "|") {
      cell += "|";
      i++;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function isTableStart(lines: string[], i: number): boolean {
  if (i + 1 >= lines.length) return false;
  const head = ln(lines, i);
  const separator = ln(lines, i + 1);
  if (!head.includes("|") || !TABLE_SEPARATOR.test(separator) || !separator.includes("-")) return false;
  return splitRow(head).length === splitRow(separator).length || separator.includes("|");
}

function startsBlock(lines: string[], i: number): boolean {
  const line = ln(lines, i);
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    RULE.test(line) ||
    /^\s*>/.test(line) ||
    /^\s*(\$\$|\\\[)/.test(line) ||
    LIST_ITEM.test(line) ||
    isTableStart(lines, i)
  );
}

function indentOf(line: string): number {
  const match = /^(\s*)/.exec(line);
  return (match?.[1] ?? "").replace(/\t/g, "    ").length;
}

function parseList(lines: string[], from: number): { block: ChatBlock; next: number } {
  const first = LIST_ITEM.exec(ln(lines, from))!;
  const baseIndent = indentOf(ln(lines, from));
  const ordered = /\d/.test((first[2] ?? ""));
  const start = ordered ? Number.parseInt((first[2] ?? ""), 10) : 1;
  const items: ChatListItem[] = [];
  let i = from;

  while (i < lines.length) {
    const line = ln(lines, i);
    const match = LIST_ITEM.exec(line);
    if (match && indentOf(line) === baseIndent && /\d/.test((match[2] ?? "")) === ordered) {
      let body = (match[3] ?? "");
      let checked: boolean | null = null;
      const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
      if (task) {
        checked = (task[1] ?? "") !== " ";
        body = (task[2] ?? "");
      }
      const textLines = [body];
      i++;
      let sublist: ChatBlock | null = null;
      while (i < lines.length) {
        const more = ln(lines, i);
        if (!more.trim()) {
          // A blank line ends the item unless the list carries on after it.
          const after = ln(lines, i + 1);
          if (i + 1 < lines.length && LIST_ITEM.test(after) && indentOf(after) >= baseIndent) {
            i++;
            continue;
          }
          break;
        }
        const inner = LIST_ITEM.exec(more);
        if (inner && indentOf(more) > baseIndent) {
          const nested = parseList(lines, i);
          sublist = nested.block;
          i = nested.next;
          continue;
        }
        if (inner || (indentOf(more) <= baseIndent && startsBlock(lines, i))) break;
        textLines.push(more.trim());
        i++;
      }
      items.push({ children: parseChatInline(textLines.join("\n")), checked, sublist });
      continue;
    }
    break;
  }
  return { block: { type: "list", ordered, start, items }, next: i };
}

export function parseChatMarkdown(source: string): ChatBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ChatBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = ln(lines, i);
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? "```";
      const body: string[] = [];
      i++;
      let open = true;
      while (i < lines.length) {
        if (ln(lines, i).trim().startsWith(marker.charAt(0).repeat(marker.length)) && /^\s*[`~]+\s*$/.test(ln(lines, i))) {
          open = false;
          i++;
          break;
        }
        body.push(ln(lines, i));
        i++;
      }
      blocks.push({ type: "code", lang: (fence[2] ?? "").toLowerCase(), value: body.join("\n"), open });
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.startsWith("$$") || trimmed.startsWith("\\[")) {
      const close = trimmed.startsWith("$$") ? "$$" : "\\]";
      const rest = trimmed.slice(2);
      const sameLine = rest.indexOf(close);
      if (sameLine >= 0) {
        blocks.push({ type: "math", value: rest.slice(0, sameLine).trim() });
        const after = rest.slice(sameLine + 2).trim();
        if (after) blocks.push({ type: "paragraph", children: parseChatInline(after) });
        i++;
        continue;
      }
      const body: string[] = rest.trim() ? [rest] : [];
      i++;
      while (i < lines.length) {
        const at = ln(lines, i).indexOf(close);
        if (at >= 0) {
          if (ln(lines, i).slice(0, at).trim()) body.push(ln(lines, i).slice(0, at));
          i++;
          break;
        }
        body.push(ln(lines, i));
        i++;
      }
      blocks.push({ type: "math", value: body.join("\n").trim() });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(4, (heading[1] ?? "").length) as 1 | 2 | 3 | 4;
      blocks.push({ type: "heading", level, children: parseChatInline((heading[2] ?? "")) });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(ln(lines, i))) {
        body.push(ln(lines, i).replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", children: parseChatMarkdown(body.join("\n")) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const head = splitRow(ln(lines, i));
      const align: Align[] = splitRow(ln(lines, i + 1)).map((cell) => {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":");
        return left && right ? "center" : right ? "right" : left ? "left" : null;
      });
      const rows: ChatInline[][][] = [];
      i += 2;
      while (i < lines.length && ln(lines, i).trim() && ln(lines, i).includes("|")) {
        const cells = splitRow(ln(lines, i));
        rows.push(head.map((_, c) => parseChatInline(cells[c] ?? "")));
        i++;
      }
      blocks.push({
        type: "table",
        align: head.map((_, c) => align[c] ?? null),
        head: head.map((cell) => parseChatInline(cell)),
        rows,
      });
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const { block, next } = parseList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }

    const body: string[] = [];
    while (i < lines.length && ln(lines, i).trim() && !(body.length > 0 && startsBlock(lines, i))) {
      body.push(ln(lines, i).trim());
      i++;
    }
    blocks.push({ type: "paragraph", children: parseChatInline(body.join("\n")) });
  }
  return blocks;
}

/** The text of an answer as a person would paste it: the Markdown, minus nothing. */
export function plainText(blocks: ChatBlock[]): string {
  const inline = (nodes: ChatInline[]): string =>
    nodes
      .map((n) => {
        switch (n.type) {
          case "text":
          case "code":
          case "math":
            return n.value;
          case "br":
            return "\n";
          default:
            return inline(n.children);
        }
      })
      .join("");
  return blocks
    .map((b) => {
      switch (b.type) {
        case "paragraph":
        case "heading":
          return inline(b.children);
        case "list":
          return b.items.map((item, n) => `${b.ordered ? `${b.start + n}.` : "-"} ${inline(item.children)}`).join("\n");
        case "quote":
          return plainText(b.children);
        case "rule":
          return "";
        case "code":
        case "math":
          return b.value;
        case "table":
          return [b.head, ...b.rows].map((row) => row.map(inline).join("\t")).join("\n");
      }
    })
    .filter(Boolean)
    .join("\n\n");
}
