/**
 * Server-only loader for articles published through BabyLoveGrowth (BLG).
 *
 * The 13 hand-written posts in `components/BlogIndex.tsx` + `content/blog/*.md`
 * stay the source of truth for the existing archive; BLG articles are fetched
 * at build/ISR time and merged into the same /blog page, post route and
 * sitemap. If the API key is missing or the API is down this returns [] so the
 * blog still builds with the existing posts.
 */

import { BlogClient, type BlogArticleSummary } from "babylovegrowth-next-js-blog";
import fs from "node:fs";
import path from "node:path";
import type { Post } from "@/components/BlogIndex";
import { stripLeadingCoverMarkdown } from "./strip-cover-image";

/** BLG data is cached for a day in production, ~10s in dev. */
export const BLOG_REVALIDATE_SECONDS =
  process.env.NODE_ENV === "development" ? 10 : 86400;

/**
 * Generated-but-unpublished BLG articles are shown only on Vercel preview
 * deployments (or when BABYLOVEGROWTH_INCLUDE_DRAFTS=true locally) so they can
 * be reviewed before anyone publishes them in BLG. Production never sees them.
 */
const INCLUDE_DRAFTS =
  process.env.VERCEL_ENV === "preview" ||
  process.env.BABYLOVEGROWTH_INCLUDE_DRAFTS === "true";

const FALLBACK_IMAGE = "/blog/general-dentist.jpg";
const DEFAULT_CATEGORY = "Dental Health";

/* BLG rate-limits each API key (2 req/s, 30 req/min). A build renders every
   article page, often from several workers at once, so space requests out in
   this process and back off + retry on 429 instead of silently dropping the
   article. */
const MIN_GAP_MS = 700;
const MAX_RETRIES = 3;
let lastRequestAt = 0;
let queue: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const throttledFetch: typeof fetch = (input, init) => {
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastRequestAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();
      const res = await fetch(input, init);
      if (res.status !== 429 || attempt >= MAX_RETRIES) return res;
      await sleep(3000 * (attempt + 1));
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
};

const client = process.env.BABYLOVEGROWTH_BLOG_API_KEY
  ? new BlogClient({
      apiKey: process.env.BABYLOVEGROWTH_BLOG_API_KEY,
      baseUrl: process.env.BABYLOVEGROWTH_BLOG_API_URL,
      revalidate: BLOG_REVALIDATE_SECONDS,
      fetch: throttledFetch,
    })
  : null;

export type RemotePost = Post & {
  /** ISO timestamp of the last BLG edit (for sitemap lastmod). */
  updatedISO: string;
  source: "blg";
};

export type RemoteBlogPost = RemotePost & {
  body: string;
  /** BLG-provided Article/FAQ JSON-LD, if any. */
  faqJsonLd: Record<string, unknown> | null;
};

/*
 * Fee corrections for BabyLoveGrowth articles (2026-11-16).
 *
 * These BLG posts state outdated numbers as "our published fee". The real
 * fees are the ones on the procedure pages (see docs/blog-prices-2026-11-16.md):
 * implant from $8,474, three-unit bridge $5,847–$6,651, back-tooth crown
 * $1,949–$2,351. Until the articles are edited in the BLG dashboard, the exact
 * wrong ranges are rewritten here, only for these slugs, so cited national
 * estimates elsewhere in the same posts are left untouched. Once the dashboard
 * copy is fixed these patterns stop matching and this becomes a no-op.
 */
// Replacers are functions, not strings: in a replacement string "$1,949"
// would be read as capture group 1 followed by ",949".
const FEE_FIXES: { pattern: RegExp; replace: (m: string, sep?: string) => string }[] = [
  // Single implant: "$4,000 to $6,000" / "$4,000–$6,000"
  { pattern: /\$4,000\s*(?:to|–|-|—)\s*\$6,000/g, replace: () => "from $8,474" },
  // Three-unit bridge: "$3,000 to $4,500" / "$3,000–$4,500"
  { pattern: /\$3,000(\s*(?:to|–|-|—)\s*)\$4,500/g, replace: (_m, sep = " to ") => `$5,847${sep}$6,651` },
  // Crown (back tooth): "$1,200–$1,800"
  { pattern: /\$1,200(\s*(?:to|–|-|—)\s*)\$1,800/g, replace: (_m, sep = "–") => `$1,949${sep}$2,351` },
];
const FEE_FIX_SLUGS = new Set(["maryland-bridge", "implant-supported-dentures"]);

function fixFees(slug: string, text: string): string {
  if (!FEE_FIX_SLUGS.has(slug) || !text) return text;
  return FEE_FIXES.reduce((t, f) => t.replace(f.pattern, f.replace), text);
}

function fixFeesJson(
  slug: string,
  json: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!json || !FEE_FIX_SLUGS.has(slug)) return json;
  return JSON.parse(fixFees(slug, JSON.stringify(json)));
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function toPost(a: BlogArticleSummary): RemotePost {
  const published = a.published_at || a.created_at;
  return {
    slug: a.slug,
    title: a.title,
    date: formatDate(published),
    dateISO: published.slice(0, 10),
    category: a.keywords?.[0] ?? a.seedKeyword ?? DEFAULT_CATEGORY,
    image: a.hero_image_url || FALLBACK_IMAGE,
    alt: a.title,
    excerpt: fixFees(a.slug, a.excerpt || a.meta_description || ""),
    updatedISO: a.updated_at || published,
    source: "blg",
  };
}

type DraftArticle = BlogArticleSummary & {
  content_markdown: string;
  faqJsonLd: Record<string, unknown> | null;
};

/** Generated-only articles snapshotted by scripts/blg-sync-drafts.mjs. */
function loadDrafts(): DraftArticle[] {
  if (!INCLUDE_DRAFTS) return [];
  try {
    const file = path.join(process.cwd(), "content", "blg", "drafts.json");
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return [];
  }
}

let listPromise: Promise<RemotePost[]> | null = null;

/** One list request per process, however many pages ask for it. */
export function getRemotePosts(): Promise<RemotePost[]> {
  listPromise ??= (async () => {
    const drafts = loadDrafts().map(toPost);
    if (!client) return drafts;
    try {
      const articles = await client.getAllArticles({ publishedOnly: true });
      const live = articles.map(toPost);
      const liveSlugs = new Set(live.map((p) => p.slug));
      return [...live, ...drafts.filter((d) => !liveSlugs.has(d.slug))];
    } catch (err) {
      console.error("[blog] BabyLoveGrowth fetch failed:", err);
      return drafts;
    }
  })();
  return listPromise;
}

export async function getRemotePostBySlug(
  slug: string,
): Promise<RemoteBlogPost | null> {
  const draft = loadDrafts().find((d) => d.slug === slug);
  if (draft) return { ...toPost(draft), body: draft.content_markdown, faqJsonLd: draft.faqJsonLd };
  if (!client) return null;
  try {
    const a = await client.getArticleBySlug(slug);
    if (!a || !a.published) return null;
    return {
      ...toPost(a),
      // The hero already shows the cover, so drop a matching image at the top of the body.
      body: stripLeadingCoverMarkdown(fixFees(a.slug, a.content_markdown), a.hero_image_url),
      faqJsonLd: fixFeesJson(a.slug, a.faqJsonLd),
    };
  } catch (err) {
    // The client returns null only for a real 404 (handled above). Anything
    // else (429, 5xx, network) must not become notFound(), which ISR would
    // cache for the revalidate window. Rethrow so it is a 500 that retries.
    console.error(`[blog] BabyLoveGrowth article "${slug}" failed:`, err);
    throw err;
  }
}
