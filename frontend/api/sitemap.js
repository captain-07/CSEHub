/**
 * `/sitemap.xml`, served as a Vercel Function and reached through the rewrite in
 * `vercel.json`.
 *
 * The site itself is static, so a checked-in XML file could only ever list the
 * articles that existed on the last deploy. This asks the API instead, which
 * means a newly published lesson is discoverable without a frontend redeploy.
 *
 * Deliberately CommonJS: `frontend/` has no `package.json`, so Vercel treats
 * every `.js` file here as CommonJS. Adding `"type": "module"` would break both
 * functions in this directory unless they were renamed.
 */

// Mirrors `DEPLOYED_API_BASE_URL` in frontend/js/config.js. It is duplicated
// because that module reads `window` at import time and cannot be loaded in a
// Node function; override either with CSEHUB_API_BASE_URL in the Vercel project.
const API_BASE_URL = process.env.CSEHUB_API_BASE_URL || 'https://csehub-ezdl.onrender.com';

// Pages that always exist, whether or not the API answers.
const STATIC_PAGES = ['/', '/articles', '/categories'];

// Bounds the work when the API paginates through a large library.
const MAX_PAGES = 50;
// The API sleeps on Render's free tier and can take ~20 s to answer a cold
// request; a function is capped at `maxDuration` in vercel.json.
const FETCH_TIMEOUT_MS = 20000;

function originOf(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${host}`;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** A W3C datetime, or nothing — a malformed `lastmod` is worse than none. */
function lastmod(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/**
 * Every published article, following DRF's own `next` links.
 *
 * Paging by URL rather than by number keeps this correct if PAGE_SIZE or the
 * pagination class changes; the loop stops on a page with no `next`.
 */
async function fetchArticles() {
  const articles = [];
  let url = `${API_BASE_URL.replace(/\/$/, '')}/api/articles/?page=1`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    for (let page = 0; url && page < MAX_PAGES; page += 1) {
      let data;
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) break;
        data = await response.json();
      } catch {
        // A page that failed or timed out ends the walk, but whatever was
        // already collected is still published.
        break;
      }
      // `next` may be null (last page) or absolute; a relative one is resolved
      // against the API origin by fetch itself, so either shape is safe.
      articles.push(...(Array.isArray(data) ? data : data.results || []));
      url = Array.isArray(data) ? null : data.next;
    }
  } finally {
    clearTimeout(timer);
  }

  return articles;
}

module.exports = async (req, res) => {
  const origin = originOf(req);

  let articles = [];
  try {
    articles = await fetchArticles();
  } catch (error) {
    // A sitemap that lists only the static pages is still valid and still
    // better than a 500; the next crawl picks the articles up.
    console.error('sitemap: article fetch failed', error);
  }

  const entries = STATIC_PAGES.map((path) => ({ loc: `${origin}${path}`, mod: '' }));

  for (const article of articles) {
    if (!article?.slug) continue;
    entries.push({
      loc: `${origin}/article?slug=${encodeURIComponent(article.slug)}`,
      mod: lastmod(article.updated_at || article.created_at),
    });
  }

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    ({ loc, mod }) => `  <url>
    <loc>${escapeXml(loc)}</loc>${mod ? `\n    <lastmod>${mod}</lastmod>` : ''}
  </url>`
  )
  .join('\n')}
</urlset>
`;

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  // Cached at the edge for an hour: a crawl never has to wait on the API, and a
  // publish is visible to it within the hour.
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
  res.status(200).send(body);
};
