/**
 * Tiny mustache-subset renderer + markdown-lite converters for the med plan.
 *
 * Template syntax:
 *   {{var}}                 — insert a value ("" when missing)
 *   {{#key}}...{{/key}}     — array: repeat per item · truthy: render once ·
 *                             falsy/empty: skip
 *   {{^key}}...{{/key}}     — inverted: render only when key is falsy/empty
 *   # Heading / ## Heading  — markdown-style headings (start of line)
 *   **bold**                — bold inline
 *
 * The rendered text keeps the markdown markers; `toPlainText` strips them for
 * the share sheet / <pre> display, `toHtml` converts them to headings that
 * Notes pastes as its Title/Heading styles.
 */

export type TemplateValue = string | number | boolean | null | undefined | TemplateContext | TemplateValue[];
export type TemplateContext = { [key: string]: TemplateValue };

type Node =
  | { type: "text"; value: string }
  | { type: "var"; name: string }
  | { type: "section"; name: string; inverted: boolean; children: Node[] };

const TAG = /\{\{(#|\/|\^)?\s*([\w.]+)\s*\}\}/g;

/** Trim tag-only lines so {{#section}} / {{/section}} markers don't leave
 * blank lines behind (mustache "standalone tag" behavior). */
function stripStandaloneTags(template: string): string {
  return template.replace(/^[ \t]*\{\{[#/^][\w.]+\}\}[ \t]*\r?\n/gm, (m) => m.trim());
}

function parse(template: string): Node[] {
  const cleaned = stripStandaloneTags(template);

  const root: Node[] = [];
  const stack: { name: string; children: Node[] }[] = [{ name: "", children: root }];
  let last = 0;

  for (const match of cleaned.matchAll(TAG)) {
    const [raw, sigil, name] = match;
    const start = match.index;
    if (start > last) {
      stack[stack.length - 1].children.push({ type: "text", value: cleaned.slice(last, start) });
    }
    last = start + raw.length;

    if (sigil === "#" || sigil === "^") {
      const section = { name, children: [] as Node[] };
      stack[stack.length - 1].children.push({
        type: "section",
        name,
        inverted: sigil === "^",
        children: section.children,
      });
      stack.push(section);
    } else if (sigil === "/") {
      if (stack.length < 2 || stack[stack.length - 1].name !== name) {
        throw new Error(`Unexpected closing tag {{/${name}}}`);
      }
      stack.pop();
    } else {
      stack[stack.length - 1].children.push({ type: "var", name });
    }
  }
  if (stack.length !== 1) {
    throw new Error(`Unclosed section {{#${stack[stack.length - 1].name}}}`);
  }
  if (last < cleaned.length) {
    root.push({ type: "text", value: cleaned.slice(last) });
  }
  return root;
}

/** Resolve a name through the context stack; "a.b" walks into objects. */
function lookup(name: string, contexts: TemplateContext[]): TemplateValue {
  const [head, ...rest] = name === "." ? ["."] : name.split(".");
  let value: TemplateValue = undefined;
  for (let i = contexts.length - 1; i >= 0; i--) {
    if (head in contexts[i]) {
      value = contexts[i][head];
      break;
    }
  }
  for (const key of rest) {
    if (value === null || typeof value !== "object" || Array.isArray(value) || !(key in value)) return undefined;
    value = (value as TemplateContext)[key];
  }
  return value;
}

function renderNodes(nodes: Node[], contexts: TemplateContext[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += node.value;
    } else if (node.type === "var") {
      const value = lookup(node.name, contexts);
      out += value === null || value === undefined || value === false ? "" : String(value);
    } else {
      const value = lookup(node.name, contexts);
      const empty = value === null || value === undefined || value === false || value === "" || (Array.isArray(value) && value.length === 0);
      if (node.inverted) {
        if (empty) out += renderNodes(node.children, contexts);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          const child = typeof item === "object" && item !== null && !Array.isArray(item) ? (item as TemplateContext) : { ".": item };
          out += renderNodes(node.children, [...contexts, child]);
        }
      } else if (!empty) {
        // Truthy scalar/object: render once (scalars stay addressable by name).
        const child = typeof value === "object" ? (value as TemplateContext) : {};
        out += renderNodes(node.children, [...contexts, child]);
      }
    }
  }
  return out;
}

/**
 * Browsers submit <textarea> values with CRLF line endings, so a template
 * saved from the admin editor arrives as "\r\n". A stray "\r" breaks heading
 * detection ("# Title\r" isn't a heading), so everything works on "\n".
 */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Render the template to markdown-lite text. Throws on malformed templates. */
export function renderTemplate(template: string, data: TemplateContext): string {
  const normalized = normalizeNewlines(template);
  const rendered = renderNodes(parse(normalized), [data]);
  // Skipped sections leave their surrounding blank lines stacked up. Collapse
  // runs down to the most consecutive blank lines the template itself uses
  // (at least one), so deliberate double spacing survives.
  const runs = stripStandaloneTags(normalized).match(/\n+/g) ?? [];
  const maxNewlines = Math.max(2, ...runs.map((r) => r.length));
  return (
    rendered.replace(new RegExp(`\\n{${maxNewlines + 1},}`, "g"), "\n".repeat(maxNewlines)).trim() + "\n"
  );
}

/**
 * Every value a template prints or repeats over. A name used only to leave
 * something out ({{^key}}) isn't one: it prints nothing of its own. Throws on
 * malformed templates.
 */
export function templateNames(template: string): Set<string> {
  const names = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const node of nodes) {
      if (node.type === "text") continue;
      if (node.type === "var" || !node.inverted) names.add(node.name);
      if (node.type === "section") walk(node.children);
    }
  };
  walk(parse(normalizeNewlines(template)));
  return names;
}

/** Strip markdown markers for plain-text output (share sheet, <pre> display). */
export function toPlainText(rendered: string): string {
  return normalizeNewlines(rendered)
    .split("\n")
    .map((line) => line.replace(/^(#{1,3})\s+/, "").replace(/\*\*(.+?)\*\*/g, "$1"))
    .join("\n");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Written inline: browsers copy with the page's CSS, which makes headings plain. */
const SIZES = { h1: 24, h2: 18, h3: 16, div: 14 };

/**
 * Convert to simple HTML for the rich-text clipboard flavor. Notes ignores
 * the tags and goes by font size: the most common size is body text, larger
 * ones are headings, and the largest is the Title, but only if a single line
 * has it. So the first "#" is the title and any later one is a heading.
 * Indentation is preserved with non-breaking spaces.
 */
export function toHtml(rendered: string): string {
  const lines = normalizeNewlines(rendered).split("\n");
  const parts: string[] = [];
  let titled = false;
  const block = (tag: keyof typeof SIZES, html: string) =>
    parts.push(`<${tag} style="font-size:${SIZES[tag]}px${tag === "div" ? "" : ";font-weight:700"}">${html}</${tag}>`);
  for (const line of lines) {
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      block(level === 1 && !titled ? "h1" : level === 3 ? "h3" : "h2", inlineHtml(heading[2]));
      titled ||= level === 1;
      continue;
    }
    if (line.trim() === "") {
      block("div", "<br>");
      continue;
    }
    const indented = line.replace(/^ +/, (spaces) => "&nbsp;".repeat(spaces.length));
    block("div", inlineHtml(indented, true));
  }
  return parts.join("");

  function inlineHtml(text: string, alreadyEscapedLeading = false): string {
    // Leading &nbsp; runs are already entities; escape the rest.
    let prefix = "";
    let body = text;
    if (alreadyEscapedLeading) {
      const m = text.match(/^((?:&nbsp;)+)/);
      if (m) {
        prefix = m[1];
        body = text.slice(m[1].length);
      }
    }
    return prefix + escapeHtml(body).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  }
}
