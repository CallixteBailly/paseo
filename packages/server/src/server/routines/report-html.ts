import { parseFragment, type DefaultTreeAdapterMap } from "parse5";

type Node = DefaultTreeAdapterMap["node"];
type ElementNode = DefaultTreeAdapterMap["element"];

/**
 * The report page an agent wrote is rebuilt from an allowlist before it is kept or shown: the
 * tags of a report, the layout and state classes of the page of a routine, and nothing else. A
 * script, a style, a frame, an image, a form and every attribute that could run or load are
 * dropped. Only a link of the web is kept, and it opens without giving this page away.
 */

const ALLOWED_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "p",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "caption",
  "tr",
  "th",
  "td",
  "strong",
  "b",
  "em",
  "i",
  "code",
  "pre",
  "blockquote",
  "a",
  "details",
  "summary",
  "aside",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "span",
  "hr",
  "br",
  "time",
  "small",
  "abbr",
  "kbd",
  "mark",
  "sub",
  "sup",
]);

/** Elements whose whole content is dropped with them. */
const DROPPED_WITH_CONTENT = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "template",
  "svg",
  "math",
  "noembed",
  "noframes",
  "textarea",
  "title",
  "noscript",
]);

/** The void elements that take no closing tag. */
const VOID_TAGS = new Set(["br", "hr"]);

/** Layout classes of the page of a routine, then the state classes of a figure or a note. */
const ALLOWED_CLASSES = new Set([
  "r-lead",
  "r-kpis",
  "r-todo",
  "r-steps",
  "r-grid",
  "r-note",
  "is-done",
  "is-todo",
  "is-failed",
  "is-skipped",
  "is-good",
  "is-warn",
  "is-bad",
]);

/** Only a page of the web opens from a report; a control character in it kills the link. */
function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (href.length === 0 || href.length > 2000) {
    return null;
  }
  if (!/^https?:\/\//i.test(href)) {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(href)) {
    return null;
  }
  try {
    const url = new URL(href);
    // Credentials in the address are stripped, never kept.
    if (url.username !== "" || url.password !== "") {
      url.username = "";
      url.password = "";
    }
    return url.toString();
  } catch {
    return null;
  }
}

function allowedClassTokens(raw: string): string | null {
  const kept = raw
    .split(/\s+/)
    .filter((token) => ALLOWED_CLASSES.has(token))
    .slice(0, 8);
  return kept.length > 0 ? kept.join(" ") : null;
}

function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(text: string): string {
  return escapeText(text).replace(/"/g, "&quot;");
}

/** One attribute that survives, or null when it is dropped. */
function renderAttribute(element: ElementNode, name: string, raw: string): string | null {
  if (name === "class") {
    const classes = allowedClassTokens(raw);
    return classes === null ? null : ` class="${escapeAttribute(classes)}"`;
  }
  if (name === "href" && element.tagName === "a") {
    const href = safeHref(raw);
    return href === null
      ? null
      : ` href="${escapeAttribute(href)}" rel="noopener noreferrer" target="_blank"`;
  }
  if (
    (name === "colspan" || name === "rowspan") &&
    (element.tagName === "td" || element.tagName === "th") &&
    /^[1-9]\d{0,3}$/.test(raw)
  ) {
    return ` ${name}="${raw}"`;
  }
  if (name === "start" && element.tagName === "ol" && /^[1-9]\d{0,6}$/.test(raw)) {
    return ` start="${raw}"`;
  }
  if (name === "open" && element.tagName === "details") {
    return " open";
  }
  if (name === "datetime" && element.tagName === "time" && /^[\d\-T:+.]{1,40}$/.test(raw)) {
    return ` datetime="${escapeAttribute(raw)}"`;
  }
  return null;
}

/** The attributes of an element that survive, in the order the report wrote them. */
function attributesOf(element: ElementNode): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const attr of element.attrs) {
    if (seen.has(attr.name)) {
      continue;
    }
    seen.add(attr.name);
    const rendered = renderAttribute(element, attr.name.toLowerCase(), attr.value);
    if (rendered !== null) {
      out.push(rendered);
    }
  }
  return out.join("");
}

function appendChildren(out: string[], nodes: Node[]): void {
  for (const node of nodes) {
    appendNode(out, node);
  }
}

function appendNode(out: string[], node: Node): void {
  if (node.nodeName === "#text") {
    out.push(escapeText((node as DefaultTreeAdapterMap["textNode"]).value));
    return;
  }
  if (!("tagName" in node)) {
    return;
  }
  const element = node as ElementNode;
  const tag = element.tagName;
  if (DROPPED_WITH_CONTENT.has(tag)) {
    return;
  }
  if (tag === "comment" || tag === "#documentType") {
    // Comments and doctypes never reach this walker; kept for safety.
    return;
  }
  if (!ALLOWED_TAGS.has(tag)) {
    if (VOID_TAGS.has(tag)) {
      return;
    }
    // A tag outside the allowlist disappears, its content stays as text.
    appendChildren(out, element.childNodes ?? []);
    return;
  }
  if (tag === "br" || tag === "hr") {
    out.push(`<${tag}>`);
    return;
  }
  out.push(`<${tag}${attributesOf(element)}>`);
  appendChildren(out, element.childNodes ?? []);
  out.push(`</${tag}>`);
}

/**
 * Rebuilds the HTML of a report from the allowlist. Anything the page of a routine cannot hold
 * goes, the text of what is dropped with it goes too, and the text that stays is escaped on the
 * way out. An empty string comes back for an empty report.
 */
export function sanitizeReportHtml(html: string): string {
  const trimmed = html.trim();
  if (trimmed === "") {
    return "";
  }
  try {
    const fragment = parseFragment(trimmed);
    const out: string[] = [];
    appendChildren(out, fragment.childNodes as Node[]);
    return out.join("").trim();
  } catch {
    return "";
  }
}
