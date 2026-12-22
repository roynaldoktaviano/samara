import sanitizeHtml from 'sanitize-html'

// HTML part of an inbound email (Resend Inbound), kept so Chat › Email shows it like a mail client
// instead of the flattened text/plain part (newsletters / template mails were a wall of tracking
// URLs). Unlike sanitizeEmailHtml (our own composer output) this keeps the sender's layout: tables,
// inline styles and <style> blocks. It is rendered only inside a sandboxed iframe without
// allow-scripts (InboundEmailFrame), and scripts, event handlers, forms, embeds and javascript:
// URLs are stripped here as well.

/** Above this the HTML isn't stored — the text body is shown instead. */
const MAX_HTML = 1_500_000

export function sanitizeInboundEmailHtml(html: string | null | undefined): string | null {
  if (!html?.trim() || html.length > MAX_HTML) return null
  const clean = sanitizeHtml(html, {
    allowedTags: [
      'html', 'head', 'body', 'meta', 'title', 'style', 'center', 'font',
      'div', 'span', 'p', 'br', 'hr', 'a', 'img', 'picture', 'source',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'ins',
      'sub', 'sup', 'small', 'big', 'mark', 'abbr', 'cite', 'q', 'blockquote', 'pre', 'code', 'kbd',
      'ul', 'ol', 'li', 'dl', 'dt', 'dd',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
      'section', 'article', 'header', 'footer', 'main', 'nav', 'aside', 'figure', 'figcaption', 'address',
    ],
    // <style> blocks carry most newsletter layout; CSS can't run script in today's browsers and the
    // frame is sandboxed without allow-scripts.
    allowVulnerableTags: true,
    allowedAttributes: {
      '*': [
        'style', 'class', 'id', 'dir', 'lang', 'title', 'align', 'valign', 'width', 'height',
        'bgcolor', 'background', 'border', 'color', 'face', 'size', 'role',
      ],
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'srcset', 'alt'],
      source: ['srcset', 'media', 'type'],
      table: ['cellpadding', 'cellspacing', 'summary'],
      td: ['colspan', 'rowspan', 'nowrap', 'headers', 'scope'],
      th: ['colspan', 'rowspan', 'nowrap', 'headers', 'scope'],
      col: ['span'], colgroup: ['span'],
      ol: ['start', 'type'], ul: ['type'], li: ['value'],
      blockquote: ['type', 'cite'],
      // no http-equiv → no refresh / redirect metas
      meta: ['charset', 'name', 'content'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel', 'cid'],
    allowedSchemesByTag: { img: ['http', 'https', 'data', 'cid'], source: ['http', 'https'] },
    allowedSchemesAppliedToAttributes: ['href', 'src', 'cite', 'background'],
    allowProtocolRelative: true,
    // keep the doc's own <style> intact (no per-property style filtering for the sender's CSS)
    parseStyleAttributes: false,
    transformTags: {
      a: (_tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
    },
    exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src,
  })
  return clean.trim() ? clean : null
}
