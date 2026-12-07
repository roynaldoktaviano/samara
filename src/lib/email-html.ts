import sanitizeHtml from 'sanitize-html'

// Server-side cleanup of the HTML produced by the Chat › Email rich-text composer
// (src/components/email-inbox/EmailComposer.tsx). Only what the toolbar can produce is kept,
// and blocks get inline styles so mail clients render it like the editor does.

const P_STYLE = 'margin:0;'
const LIST_STYLE = 'margin:0 0 0 0;padding-left:24px;'
const HEADING_STYLE: Record<string, string> = {
  h1: 'margin:0;font-size:24px;font-weight:bold;line-height:1.25;',
  h2: 'margin:0;font-size:20px;font-weight:bold;line-height:1.25;',
  h3: 'margin:0;font-size:16px;font-weight:bold;line-height:1.25;',
}
const CELL_STYLE = 'border:1px solid #d0d7de;padding:4px 8px;vertical-align:top;'

// The composer emits a blank line as an empty <p></p>. The editor/thread view give it a line of
// height (min-h), but Gmail and most clients collapse empty paragraphs to nothing, which glues
// every section together — so blank lines are sent as <p><br></p>, which clients do render.
const EMPTY_P = /(<p style="margin:0[^"]*">)(?:\s|&nbsp;|<span[^>]*>\s*<\/span>)*<\/p>/g

const COLOR = [/^#[0-9a-f]{3,8}$/i, /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*[\d.]+\s*)?\)$/i]
const PX = /^\d{1,4}px$/

/** Keeps only the given properties from an inline style string (values are re-checked by allowedStyles). */
function pick(style: string | undefined, props: string[]): string {
  if (!style) return ''
  return style.split(';')
    .map(d => d.trim())
    .filter(d => props.includes(d.split(':')[0]?.trim().toLowerCase() ?? ''))
    .map(d => d.replace(/\s*:\s*/, ':') + ';')
    .join('')
}
const BLOCK_PROPS = ['text-align', 'margin-left', 'line-height']

export function sanitizeEmailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'ul', 'ol', 'li', 'a', 'span', 'blockquote',
      'h1', 'h2', 'h3', 'hr', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    ],
    // block styles are rebuilt by transformTags below (base style + the few properties the toolbar sets)
    allowedAttributes: {
      a: ['href', 'target', 'rel'], span: ['style'], p: ['style'], ul: ['style'], ol: ['style', 'start'], li: ['style'], blockquote: ['style'],
      h1: ['style'], h2: ['style'], h3: ['style'], hr: ['style'],
      img: ['src', 'alt', 'width', 'height', 'style'],
      table: ['style', 'cellpadding', 'cellspacing', 'border'], th: ['style', 'colspan', 'rowspan'], td: ['style', 'colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowedStyles: {
      span: {
        color: COLOR,
        'background-color': COLOR,
        'font-size': [/^\d{1,2}px$/],
        'font-family': [/^[a-z0-9 ,'"-]{1,100}$/i],
      },
      '*': {
        margin: [/^[\d\spx]+$/], 'margin-left': [PX], 'padding-left': [PX], 'border-left': [/^3px solid #d0d7de$/], color: [/^#555$/],
        'text-align': [/^(left|right|center|justify)$/], 'line-height': [/^\d(\.\d{1,2})?$/],
        'list-style-type': [/^(disc|circle|square|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman)$/],
        'font-size': [PX], 'font-weight': [/^bold$/],
        border: [/^1px solid #d0d7de$/, /^none$/], 'border-top': [/^1px solid #d0d7de$/], 'border-collapse': [/^collapse$/],
        padding: [/^[\d\spx]+$/], 'vertical-align': [/^top$/], 'background-color': [/^#f6f8fa$/],
        'max-width': [/^100%$/], height: [/^auto$/], width: [PX, /^\d{1,3}%$/],
      },
    },
    transformTags: {
      p: (_tag, attribs) => ({ tagName: 'p', attribs: { ...attribs, style: P_STYLE + pick(attribs.style, BLOCK_PROPS) } }),
      h1: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, style: HEADING_STYLE.h1 + pick(attribs.style, BLOCK_PROPS) } }),
      h2: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, style: HEADING_STYLE.h2 + pick(attribs.style, BLOCK_PROPS) } }),
      h3: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, style: HEADING_STYLE.h3 + pick(attribs.style, BLOCK_PROPS) } }),
      ul: (_tag, attribs) => ({ tagName: 'ul', attribs: { ...attribs, style: LIST_STYLE + pick(attribs.style, ['list-style-type']) } }),
      ol: (_tag, attribs) => ({ tagName: 'ol', attribs: { ...attribs, style: LIST_STYLE + pick(attribs.style, ['list-style-type']) } }),
      li: (_tag, attribs) => ({ tagName: 'li', attribs: {} }),
      blockquote: (_tag, attribs) => ({ tagName: 'blockquote', attribs: { ...attribs, style: 'margin:0 0 0 8px;padding-left:12px;border-left:3px solid #d0d7de;color:#555;' } }),
      hr: () => ({ tagName: 'hr', attribs: { style: 'border:none;border-top:1px solid #d0d7de;margin:12px 0;' } }),
      img: (_tag, attribs) => ({
        tagName: 'img',
        attribs: {
          src: attribs.src ?? '', alt: attribs.alt ?? '',
          ...(/^\d{1,4}$/.test(attribs.width ?? '') ? { width: attribs.width } : {}),
          style: 'max-width:100%;height:auto;',
        },
      }),
      table: () => ({ tagName: 'table', attribs: { cellpadding: '0', cellspacing: '0', border: '0', style: 'border-collapse:collapse;margin:4px 0;' } }),
      th: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, style: CELL_STYLE + 'background-color:#f6f8fa;font-weight:bold;text-align:left;' } }),
      td: (tag, attribs) => ({ tagName: tag, attribs: { ...attribs, style: CELL_STYLE } }),
      a: (_tag, attribs) => ({ tagName: 'a', attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
    },
    exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src,
  }).replace(EMPTY_P, '$1<br /></p>')
}

/** Plain-text version of composer HTML, for previews/search and the text/plain part. */
export function emailHtmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr[^>]*>/gi, '\n———\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<\/(p|li|blockquote|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
