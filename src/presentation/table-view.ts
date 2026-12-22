/**
 * The MCP App view that shows the Markdown of a tool result in the chat.
 * Hosts with the MCP Apps extension render it in a sandboxed iframe and send
 * it the tool result. See https://modelcontextprotocol.io/extensions/apps.
 */

export const UI_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";
export const TABLE_VIEW_URI = "ui://austrian-parliament/table-view";
/** The key in the result metadata that carries the Markdown for the view. */
export const APP_VIEW_META_KEY = "io.github.austrolink/table-view";
const APPS_PROTOCOL_VERSION = "2026-01-26";

/**
 * Returns a function that turns the Markdown of the tool results into HTML.
 * The view runs this factory in the browser from its source text, so it must
 * not use imports or names from outside the function.
 */
export function createMarkdownRenderer(): (markdown: string) => string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  const escapeHtml = (text: string): string =>
    text.replace(/[&<>"']/gu, (char) => entities[char] ?? char);

  const link = (labelHtml: string, url: string, title = ""): string =>
    /^https:\/\/[^\s"'<>]+$/u.test(url)
      ? `<a href="${escapeHtml(url)}"${title === "" ? "" : ` title="${escapeHtml(title)}"`} target="_blank" rel="noopener noreferrer">${labelHtml}</a>`
      : labelHtml;
  // A bare Parliament URL shows its path, which is shorter in narrow tables.
  const shortUrl = (url: string): string =>
    url.replace(/^https:\/\/www\.parlament\.gv\.at\//u, "").replace(/\/$/u, "");

  /** Reads "[label](url)" at start; the label can contain escaped brackets. */
  function parseLink(
    text: string,
    start: number,
  ): { label: string; url: string; end: number } | undefined {
    let index = start + 1;
    while (index < text.length && text[index] !== "]") {
      index += text[index] === "\\" ? 2 : 1;
    }
    if (text[index] !== "]" || text[index + 1] !== "(") return undefined;
    let depth = 0;
    let end = index + 2;
    for (; end < text.length; end += 1) {
      const char = text[end] ?? "";
      if (/\s/u.test(char)) return undefined;
      if (char === "(") depth += 1;
      if (char === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    if (text[end] !== ")") return undefined;
    return {
      label: text.slice(start + 1, index),
      url: text.slice(index + 2, end),
      end: end + 1,
    };
  }

  /** Links, bare URLs, bold text, code, and escaped characters. */
  function inline(text: string): string {
    let html = "";
    let bold = false;
    let index = 0;
    while (index < text.length) {
      const char = text[index] ?? "";
      const rest = text.slice(index);
      const parsedLink = char === "[" ? parseLink(text, index) : undefined;
      if (char === "\\" && index + 1 < text.length) {
        html += escapeHtml(text[index + 1] ?? "");
        index += 2;
      } else if (rest.startsWith("**")) {
        html += bold ? "</strong>" : "<strong>";
        bold = !bold;
        index += 2;
      } else if (char === "`" && text.indexOf("`", index + 1) > index) {
        const end = text.indexOf("`", index + 1);
        html += `<code>${escapeHtml(text.slice(index + 1, end))}</code>`;
        index = end + 1;
      } else if (parsedLink !== undefined) {
        html += link(inline(parsedLink.label), parsedLink.url);
        index = parsedLink.end;
      } else if (
        rest.startsWith("https://") &&
        (index === 0 || /[\s(]/u.test(text[index - 1] ?? ""))
      ) {
        const url = (/^https:\/\/[^\s"'<>]+/u.exec(rest)?.[0] ?? "").replace(
          /[.,;:)]+$/u,
          "",
        );
        html += link(escapeHtml(shortUrl(url)), url, url);
        index += url.length;
      } else {
        html += escapeHtml(char);
        index += 1;
      }
    }
    return bold ? `${html}</strong>` : html;
  }

  /** Splits a table row at the pipes that are not escaped. */
  function cells(line: string): string[] {
    let row = line.trim();
    if (row.startsWith("|")) row = row.slice(1);
    if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
    const result: string[] = [];
    let current = "";
    for (let index = 0; index < row.length; index += 1) {
      const char = row[index] ?? "";
      if (char === "\\" && index + 1 < row.length) {
        current += char + (row[index + 1] ?? "");
        index += 1;
      } else if (char === "|") {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  }

  const isSeparator = (line: string): boolean =>
    /^\|(?:\s*:?-+:?\s*\|)+$/u.test(line.trim());

  function alignment(cell: string): string {
    if (/^:-+:$/u.test(cell)) return "center";
    return /-:$/u.test(cell) ? "right" : "";
  }

  function table(header: string[], aligns: string[], rows: string[][]): string {
    const cell = (tag: string, text: string, column: number): string => {
      const align = aligns[column] ?? "";
      return `<${tag}${align === "" ? "" : ` class="${align}"`}>${inline(text)}</${tag}>`;
    };
    const head = header.map((text, column) => cell("th", text, column));
    const body = rows.map(
      (row) =>
        `<tr>${header.map((_text, column) => cell("td", row[column] ?? "", column)).join("")}</tr>`,
    );
    return `<div class="table-block"><table><thead><tr>${head.join("")}</tr></thead><tbody>${body.join("")}</tbody></table></div>`;
  }

  const listItem = /^\s*[-*]\s+/u;

  return (markdown: string): string => {
    const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
    const blocks: string[] = [];
    let paragraph: string[] = [];
    const flush = (): void => {
      if (paragraph.length > 0) {
        blocks.push(`<p>${inline(paragraph.join(" "))}</p>`);
      }
      paragraph = [];
    };
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
      if (heading !== null) {
        flush();
        const level = heading[1]?.length ?? 3;
        blocks.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
      } else if (
        line.trim().startsWith("|") &&
        isSeparator(lines[index + 1] ?? "")
      ) {
        flush();
        const header = cells(line);
        const aligns = cells(lines[index + 1] ?? "").map(alignment);
        const rows: string[][] = [];
        index += 2;
        while ((lines[index] ?? "").trim().startsWith("|")) {
          rows.push(cells(lines[index] ?? ""));
          index += 1;
        }
        index -= 1;
        blocks.push(table(header, aligns, rows));
      } else if (listItem.test(line)) {
        flush();
        const items: string[] = [];
        while (listItem.test(lines[index] ?? "")) {
          const item = (lines[index] ?? "").replace(listItem, "");
          items.push(`<li>${inline(item)}</li>`);
          index += 1;
        }
        index -= 1;
        blocks.push(`<ul>${items.join("")}</ul>`);
      } else if (line.startsWith(">")) {
        flush();
        const quote = line.replace(/^>\s?/u, "");
        blocks.push(`<blockquote>${inline(quote)}</blockquote>`);
      } else if (line.trim() === "") {
        flush();
      } else {
        paragraph.push(line.trim());
      }
    }
    flush();
    return blocks.join("\n");
  };
}

/** Data rows of all Markdown tables. */
export function markdownTableRows(markdown: string): number {
  let rows = 0;
  let inTable = false;
  for (const line of markdown.split("\n")) {
    const isRow = line.trim().startsWith("|");
    if (isRow && inTable) rows += 1;
    if (!isRow) inTable = false;
    if (/^\|(?:\s*:?-+:?\s*\|)+$/u.test(line.trim())) inTable = true;
  }
  return rows;
}

/** Keeps the label of each link and removes bare URLs. */
export function withoutLinks(markdown: string): string {
  return markdown
    .replace(
      /\[((?:\\.|[^\]\\])*)\]\(https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*\)/gu,
      "$1",
    )
    .replace(/https?:\/\/[^\s|)]+/gu, "");
}

// The browser part: the MCP Apps handshake, theming, size reports, links, and
// a filter and sort function for long tables. It is plain JavaScript, because
// the TypeScript configuration has no DOM types.
const VIEW_SCRIPT = `
(function () {
  var render = createMarkdownRenderer();
  var nextId = 1;
  var pending = {};
  var content = document.getElementById("content");

  function send(message) { window.parent.postMessage(message, "*"); }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params || {} }); }
  function request(method, params) {
    var id = nextId++;
    send({ jsonrpc: "2.0", id: id, method: method, params: params });
    return new Promise(function (resolve, reject) { pending[id] = { resolve: resolve, reject: reject }; });
  }

  function applyContext(context) {
    if (!context) return;
    if (context.theme === "dark" || context.theme === "light") {
      document.documentElement.style.colorScheme = context.theme;
    }
    var variables = context.styles && context.styles.variables;
    if (variables) {
      Object.keys(variables).forEach(function (name) {
        if (/^--[a-z0-9-]+$/.test(name) && typeof variables[name] === "string") {
          document.documentElement.style.setProperty(name, variables[name]);
        }
      });
    }
  }

  var lastWidth = 0;
  var lastHeight = 0;
  var sizeScheduled = false;
  function reportSize() {
    if (sizeScheduled) return;
    sizeScheduled = true;
    requestAnimationFrame(function () {
      sizeScheduled = false;
      var html = document.documentElement;
      var original = html.style.height;
      html.style.height = "max-content";
      var height = Math.ceil(html.getBoundingClientRect().height);
      html.style.height = original;
      var width = Math.ceil(window.innerWidth);
      if (width !== lastWidth || height !== lastHeight) {
        lastWidth = width;
        lastHeight = height;
        notify("ui/notifications/size-changed", { width: width, height: height });
      }
    });
  }

  function sortKey(text) {
    var value = text.trim();
    var date = /^(\\d{2})\\.(\\d{2})\\.(\\d{4})/.exec(value);
    if (date) return { number: Number(date[3] + date[2] + date[1]) };
    var numeric = value.replace(/\\./g, "").replace(",", ".");
    if (/^-?\\d+(\\.\\d+)?$/.test(numeric)) return { number: Number(numeric) };
    return { text: value.toLocaleLowerCase("de-AT") };
  }

  function compareKeys(left, right) {
    if (left.number !== undefined && right.number !== undefined) return left.number - right.number;
    var a = left.text !== undefined ? left.text : String(left.number);
    var b = right.text !== undefined ? right.text : String(right.number);
    return a.localeCompare(b, "de-AT", { numeric: true });
  }

  function enhanceTable(block) {
    var table = block.querySelector("table");
    var body = table.tBodies[0];
    var rows = Array.prototype.slice.call(body.rows);
    if (rows.length >= 8) {
      var bar = document.createElement("div");
      bar.className = "table-bar";
      var input = document.createElement("input");
      input.type = "search";
      input.placeholder = "Filtern";
      input.setAttribute("aria-label", "Tabelle filtern");
      var count = document.createElement("span");
      count.textContent = rows.length + " Zeilen";
      bar.appendChild(input);
      bar.appendChild(count);
      block.insertBefore(bar, block.firstChild);
      input.addEventListener("input", function () {
        var words = input.value.toLocaleLowerCase("de-AT").split(/\\s+/).filter(Boolean);
        var shown = 0;
        rows.forEach(function (row) {
          var text = row.textContent.toLocaleLowerCase("de-AT");
          var match = words.every(function (word) { return text.indexOf(word) >= 0; });
          row.hidden = !match;
          if (match) shown++;
        });
        count.textContent = words.length ? shown + " von " + rows.length + " Zeilen" : rows.length + " Zeilen";
        reportSize();
      });
    }
    var headers = table.tHead.rows[0].cells;
    Array.prototype.forEach.call(headers, function (header, column) {
      header.tabIndex = 0;
      header.title = "Sortieren";
      var direction = 0;
      function sort() {
        direction = direction === 1 ? -1 : 1;
        Array.prototype.forEach.call(headers, function (cell) { cell.removeAttribute("aria-sort"); });
        header.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
        rows.slice().sort(function (left, right) {
          var a = sortKey(left.cells[column] ? left.cells[column].textContent : "");
          var b = sortKey(right.cells[column] ? right.cells[column].textContent : "");
          return compareKeys(a, b) * direction;
        }).forEach(function (row) { body.appendChild(row); });
      }
      header.addEventListener("click", sort);
      header.addEventListener("keydown", function (event) {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); sort(); }
      });
    });
  }

  function markdownOf(result) {
    var meta = result && result._meta && result._meta[META_KEY];
    if (meta && typeof meta.markdown === "string") return meta.markdown;
    var text = result && result.content && result.content[0] && result.content[0].text;
    try {
      var payload = JSON.parse(text);
      var parts = [payload.displayMarkdown, payload.displayTable, payload.markdownShownInApp];
      return parts.filter(function (part) { return typeof part === "string"; }).join("\\n\\n");
    } catch (error) {
      return "";
    }
  }

  function showStatus(text) {
    content.className = "status";
    content.textContent = text;
    reportSize();
  }

  function show(result) {
    if (result && result.isError) return showStatus("Die Abfrage ist fehlgeschlagen.");
    var markdown = markdownOf(result);
    if (!markdown) return showStatus("Dieses Ergebnis hat keine Tabelle.");
    content.className = "";
    content.innerHTML = render(markdown);
    Array.prototype.forEach.call(content.querySelectorAll(".table-block"), enhanceTable);
    reportSize();
  }

  document.addEventListener("click", function (event) {
    var anchor = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!anchor) return;
    event.preventDefault();
    var url = anchor.href;
    request("ui/open-link", { url: url }).catch(function () { window.open(url, "_blank", "noopener"); });
  });

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    if (message.method === undefined) {
      var handler = pending[message.id];
      if (!handler) return;
      delete pending[message.id];
      if (message.error) handler.reject(new Error(message.error.message || "The request failed."));
      else handler.resolve(message.result);
    } else if (message.method === "ui/notifications/tool-result") {
      show(message.params);
    } else if (message.method === "ui/notifications/host-context-changed") {
      applyContext(message.params);
    } else if (message.method === "ui/notifications/tool-cancelled") {
      showStatus("Die Abfrage wurde abgebrochen.");
    } else if (message.id !== undefined && (message.method === "ui/resource-teardown" || message.method === "ping")) {
      send({ jsonrpc: "2.0", id: message.id, result: {} });
    }
  });

  new ResizeObserver(reportSize).observe(document.documentElement);
  request("ui/initialize", {
    appInfo: { name: "austrian-parliament-table-view", version: APP_VERSION },
    appCapabilities: { availableDisplayModes: ["inline"] },
    protocolVersion: PROTOCOL_VERSION
  }).then(function (result) {
    applyContext(result && result.hostContext);
    notify("ui/notifications/initialized");
    reportSize();
  });
})();
`;

const VIEW_STYLE = `
:root {
  color-scheme: light dark;
  --color-background-primary: light-dark(#ffffff, #1e1e1e);
  --color-background-secondary: light-dark(#f4f4f5, #2a2a2a);
  --color-text-primary: light-dark(#18181b, #e4e4e7);
  --color-text-secondary: light-dark(#52525b, #a1a1aa);
  --color-text-info: light-dark(#0b5cad, #6cb6ff);
  --color-border-primary: light-dark(#d4d4d8, #3f3f46);
  --font-sans: system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-text-sm-size: 13px;
}
html, body { margin: 0; padding: 0; background: transparent; }
body {
  font-family: var(--font-sans);
  font-size: var(--font-text-sm-size);
  line-height: 1.45;
  color: var(--color-text-primary);
  padding: 4px 2px 8px;
}
h1, h2, h3, h4, h5, h6 { margin: 12px 0 6px; font-size: 1.1em; }
h4, h5, h6 { font-size: 1em; }
p, ul, blockquote { margin: 6px 0; }
ul { padding-left: 20px; }
a { color: var(--color-text-info); text-decoration: none; overflow-wrap: anywhere; }
a:hover { text-decoration: underline; }
.status { color: var(--color-text-secondary); }
.table-block { overflow-x: auto; margin: 8px 0; border: 1px solid var(--color-border-primary); border-radius: 6px; }
.table-bar { display: flex; gap: 8px; align-items: center; padding: 6px; border-bottom: 1px solid var(--color-border-primary); }
.table-bar input { flex: 1; min-width: 0; font: inherit; color: inherit; background: var(--color-background-primary); border: 1px solid var(--color-border-primary); border-radius: 4px; padding: 3px 6px; }
.table-bar span { color: var(--color-text-secondary); white-space: nowrap; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: 4px 8px; border-bottom: 1px solid var(--color-border-primary); }
th { background: var(--color-background-secondary); cursor: pointer; white-space: nowrap; user-select: none; }
th[aria-sort="ascending"]::after { content: " \\25B2"; }
th[aria-sort="descending"]::after { content: " \\25BC"; }
tbody tr:last-child td { border-bottom: none; }
td.right, th.right { text-align: right; }
td.center, th.center { text-align: center; }
`;

/** The HTML document of the view. It loads no external resources. */
export function tableViewHtml(version: string): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="de">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<title>Parlament: Tabelle</title>",
    `<style>${VIEW_STYLE}</style>`,
    "</head>",
    "<body>",
    '<div id="content" class="status">Die Tabelle wird geladen …</div>',
    "<script>",
    // Development builds name functions with __name; browsers have no such helper.
    "var __name = function (target) { return target; };",
    `var APP_VERSION = ${JSON.stringify(version)};`,
    `var PROTOCOL_VERSION = ${JSON.stringify(APPS_PROTOCOL_VERSION)};`,
    `var META_KEY = ${JSON.stringify(APP_VIEW_META_KEY)};`,
    `var createMarkdownRenderer = ${createMarkdownRenderer.toString()};`,
    VIEW_SCRIPT,
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}
