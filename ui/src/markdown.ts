import { Marked, type Tokens } from 'marked';
import { escapeHtml, highlightCode } from './highlight';

function isSafeExternalUrl(href: string): boolean {
  return /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
}

function isDataImageUrl(src: string): boolean {
  return /^data:image\/[a-z0-9.+-]+;base64,/i.test(src);
}

export interface RenderedMarkdown {
  html: string;
  codeBlocks: string[];
  localImages: string[];
}

export function renderMarkdownSafe(markdownText: string): RenderedMarkdown {
  const codeBlocks: string[] = [];
  const localImages: string[] = [];
  const marked = new Marked({ gfm: true, breaks: false });

  marked.use({
    renderer: {
      html(token: Tokens.HTML | Tokens.Tag) {
        const text = token.text || '';
        const trimmed = text.trim();
        if (/^<br\s*\/?>$/i.test(trimmed)) return '<br />';
        if (/^<hr\s*\/?>$/i.test(trimmed)) return '<hr />';
        return `<span class="md-raw-html">${escapeHtml(text)}</span>`;
      },

      code(token: Tokens.Code) {
        const idx = codeBlocks.length;
        codeBlocks.push(token.text);
        const lang = (token.lang || '').trim().split(/\s+/)[0] || '';
        const label = lang || 'text';
        const highlighted = highlightCode(token.text, lang);
        return (
          `<div class="md-code-card">` +
          `<div class="md-code-header">` +
          `<span class="md-code-lang">${escapeHtml(label)}</span>` +
          `<button type="button" class="md-code-copy" data-copy-idx="${idx}" title="复制代码">复制</button>` +
          `</div>` +
          `<pre class="md-code-pre"><code class="hljs">${highlighted}</code></pre>` +
          `</div>`
        );
      },

      link(token: Tokens.Link) {
        const href = (token.href || '').trim();
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        const body = this.parser.parseInline(token.tokens);
        if (!href) return body;
        if (href.startsWith('#')) {
          return `<a href="${escapeHtml(href)}" class="md-anchor-link"${titleAttr}>${body}</a>`;
        }
        if (isSafeExternalUrl(href)) {
          return `<a href="${escapeHtml(href)}" data-external-href="${escapeHtml(href)}" class="md-ext-link"${titleAttr}>${body}</a>`;
        }
        if (/^(javascript|vbscript|data):/i.test(href)) {
          return `<span class="md-blocked-link">${body}</span>`;
        }
        return `<a href="#" data-local-href="${escapeHtml(href)}" class="md-local-link"${titleAttr}>${body}</a>`;
      },

      image(token: Tokens.Image) {
        const src = (token.href || '').trim();
        const alt = escapeHtml(token.text || '');
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        if (!src) return '';
        if (isDataImageUrl(src)) {
          return `<img src="${escapeHtml(src)}" alt="${alt}"${titleAttr} class="md-img" />`;
        }
        if (/^https?:\/\//i.test(src)) {
          return `<a href="${escapeHtml(src)}" data-external-href="${escapeHtml(src)}" class="md-img-link">${alt || escapeHtml(src)}</a>`;
        }
        if (/^(javascript|vbscript|data):/i.test(src)) return '';
        if (!localImages.includes(src)) localImages.push(src);
        return `<img data-local-img="${escapeHtml(src)}" alt="${alt}"${titleAttr} class="md-img md-img-loading" />`;
      },

      heading(token: Tokens.Heading) {
        const depth = token.depth;
        const body = this.parser.parseInline(token.tokens);
        const slug = (token.text || '')
          .toLowerCase()
          .trim()
          .replace(/[^\p{L}\p{N}\s-]/gu, '')
          .replace(/\s+/g, '-');
        return `<h${depth} id="${escapeHtml(slug)}">${body}</h${depth}>`;
      },
    },
  });

  const html = marked.parse(markdownText, { async: false }) as string;
  return { html, codeBlocks, localImages };
}

export function resolveRelativeDocPath(baseRelPath: string, href: string): string {
  const cleanHref = href.split('#')[0].trim();
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    // keep raw
  }
  const baseDirParts = baseRelPath.replace(/\\/g, '/').split('/').slice(0, -1);
  const hrefParts = decoded.replace(/\\/g, '/').split('/');
  const out = [...baseDirParts];
  for (const seg of hrefParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return out.join('/');
}
