// 零依赖安全 Markdown 渲染器（适配 MV3 严格 CSP，先转义防 XSS，支持代码块一键复制）

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderInline(escapedText) {
  // 先抽出行内代码，避免里面包含 ** 或 _ 被误解析
  const inlineCodes = [];
  let text = escapedText.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code class="md-inline-code">${code}</code>`);
    return `@@IC${idx}@@`;
  });

  // 安全链接（仅允许 http / https）
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a class="md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );

  // 粗体与斜体
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  // 还原行内代码
  text = text.replace(/@@IC(\d+)@@/g, (_m, idx) => inlineCodes[Number(idx)] || "");
  return text;
}

export function renderMarkdown(md) {
  if (!md || typeof md !== "string") return "";

  const normalized = md.replace(/\r\n/g, "\n");
  const codeBlocks = [];

  // 1. 提取围栏代码块（```lang ... ```）
  const withoutFences = normalized.replace(
    /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g,
    (_m, lang, rawCode) => {
      const idx = codeBlocks.length;
      const trimmed = rawCode.replace(/\n$/, "");
      const langLabel = escapeHtml((lang || "text").toLowerCase());
      const encoded = encodeURIComponent(trimmed);
      codeBlocks.push(
        `<div class="md-code-block">` +
          `<div class="md-code-head">` +
            `<span class="md-code-lang">${langLabel}</span>` +
            `<button type="button" class="copy-btn" data-copy-encoded="${encoded}">复制</button>` +
          `</div>` +
          `<pre><code>${escapeHtml(trimmed)}</code></pre>` +
        `</div>`
      );
      return `\n@@CB${idx}@@\n`;
    }
  );

  // 2. 逐行解析块级元素
  const lines = withoutFences.split("\n");
  const out = [];
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) { out.push("</ul>"); inUl = false; }
    if (inOl) { out.push("</ol>"); inOl = false; }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (!trimmed) {
      closeLists();
      continue;
    }

    const cbMatch = trimmed.match(/^@@CB(\d+)@@$/);
    if (cbMatch) {
      closeLists();
      out.push(codeBlocks[Number(cbMatch[1])] || "");
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      closeLists();
      out.push('<hr class="md-hr" />');
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const level = Math.min(4, hMatch[1].length + 1);
      out.push(`<h${level} class="md-h md-h${hMatch[1].length}">${renderInline(escapeHtml(hMatch[2]))}</h${level}>`);
      continue;
    }

    if (trimmed.startsWith(">")) {
      closeLists();
      const quote = trimmed.replace(/^>\s?/, "");
      out.push(`<blockquote class="md-quote">${renderInline(escapeHtml(quote))}</blockquote>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) { out.push("</ol>"); inOl = false; }
      if (!inUl) { out.push('<ul class="md-list">'); inUl = true; }
      out.push(`<li>${renderInline(escapeHtml(ulMatch[1]))}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (!inOl) { out.push('<ol class="md-list">'); inOl = true; }
      out.push(`<li>${renderInline(escapeHtml(olMatch[1]))}</li>`);
      continue;
    }

    closeLists();
    out.push(`<p class="md-p">${renderInline(escapeHtml(trimmed))}</p>`);
  }

  closeLists();
  return out.join("");
}
