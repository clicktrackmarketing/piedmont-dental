/**
 * BLG article HTML usually opens with the post's cover image, which the page
 * already renders as its own hero, so the same picture shows twice. These
 * helpers drop that leading image when (and only when) its path matches the
 * cover image. Other in-body images are kept.
 */

/** Path of an image URL for comparison: no origin, query or hash, decoded, lowercased. */
function imagePathKey(url: string): string {
  const decode = (v: string) => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  let value = url.trim().replace(/&amp;/g, "&");
  // Unwrap next/image style URLs: /_next/image?url=<encoded original>&w=..
  const wrapped = value.match(/[?&]url=([^&]+)/);
  if (value.includes("/_next/image") && wrapped) value = decode(wrapped[1]);
  value = value.split("#")[0].split("?")[0];
  value = value.replace(/^(?:https?:)?\/\/[^/]+/i, "");
  return decode(value).toLowerCase();
}

/**
 * Removes the body's leading image (plus an otherwise empty <p>/<figure>/<div>/<a>
 * wrapper) when its path matches the cover image. Leading whitespace, HTML
 * comments and JSON-LD <script> blocks before the image are skipped over.
 */
export function stripLeadingCoverImage(html: string, coverImageUrl?: string | null): string {
  if (!html || !coverImageUrl) return html;
  const lead =
    /^((?:\s|<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>)*)(?:<(p|figure|div)\b[^>]*>\s*)?(?:<a\b[^>]*>\s*)?<img\b([^>]*)>\s*(?:<\/a>\s*)?(?:<br\s*\/?>\s*)?(?:<\/\2>\s*)?/i;
  const match = html.match(lead);
  if (!match) return html;
  const src = match[3].match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const imgSrc = src?.[1] ?? src?.[2];
  if (!imgSrc || imagePathKey(imgSrc) !== imagePathKey(coverImageUrl)) return html;
  // Wrapper holds other content (e.g. a figcaption or text): leave it alone.
  if (match[2] && !new RegExp(`</${match[2]}>\\s*$`, "i").test(match[0])) return html;
  return (match[1] + html.slice(match[0].length)).trim();
}

function plainText(v: string): string {
  return v
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&#39;|&apos;|[\u2018\u2019]/g, "'")
    .replace(/&quot;|[\u201C\u201D]/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Removes the body's first <h1> only when its text is exactly the page title
 * (the page already renders the title), so a different heading is never lost.
 */
export function stripDuplicateH1(html: string, title?: string | null): string {
  if (!html || !title) return html;
  const m = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (!m || plainText(m[1]) !== plainText(title)) return html;
  return html.replace(m[0], "").trim();
}

/** Duplicate H1 first, then the duplicate cover image. */
export function dedupeBlgBody(
  html: string,
  opts: { title?: string | null; coverImageUrl?: string | null },
): string {
  return stripLeadingCoverImage(stripDuplicateH1(html, opts.title), opts.coverImageUrl);
}

/**
 * Markdown version for sites that render `content_markdown`: drops a leading
 * `![alt](url)` image (after an optional `# Title` line) when its path
 * matches the cover image. Falls back to the HTML check for raw <img> tags.
 */
export function stripLeadingCoverMarkdown(md: string, coverImageUrl?: string | null): string {
  if (!md || !coverImageUrl) return md;
  const lead = /^(\s*#[^\n]*\n+)?\s*!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)[ \t]*\n*/;
  const m = md.match(lead);
  if (m) {
    if (imagePathKey(m[2]) !== imagePathKey(coverImageUrl)) return md;
    return ((m[1] ?? "") + md.slice(m[0].length)).trim();
  }
  return stripLeadingCoverImage(md, coverImageUrl);
}
