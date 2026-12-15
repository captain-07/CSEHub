/**
 * Page-level search metadata: canonical URLs, `og:url` and schema.org
 * structured data.
 *
 * This is the single writer of those tags — `article.js` imports the helpers
 * rather than keeping a second copy, because two places deciding what a page's
 * canonical URL is would eventually disagree, and a canonical that points at
 * the wrong page de-indexes the right one.
 *
 * Absolute URLs are derived from `location.origin` instead of being hardcoded:
 * the site is served from a production domain, from per-branch Vercel preview
 * hosts and from `localhost:3000`, and a canonical baked into the HTML would be
 * correct on exactly one of them.
 */

const SITE_NAME = 'CSEHub';
const SITE_DESCRIPTION =
  'Practical computer science articles on data structures, algorithms, systems, databases and languages, with runnable code examples.';

/** The social card every page falls back to when it has no image of its own. */
const DEFAULT_OG_IMAGE = 'og-image.png';

/** Resolves a site-relative path against the host serving the page. */
export function absoluteUrl(path = '/') {
  return new URL(path, window.location.origin).toString();
}

/**
 * The canonical path for the current page.
 *
 * Query strings and fragments are dropped (`?search=`, `?page=2` and `?tag=dsa`
 * are views of the same library, not separate documents), and the `.html`
 * extension goes with them because `vercel.json` serves clean URLs.
 */
function canonicalPath() {
  const path = window.location.pathname.replace(/\.html$/, '').replace(/\/index$/, '/');
  return path || '/';
}

/**
 * Sets a meta tag, creating it when the page does not ship one.
 *
 * `property` is for Open Graph, which uses `property=` where HTML metadata and
 * Twitter cards use `name=` — they are different namespaces, so `og:title` and
 * `twitter:title` are two tags with two values.
 */
export function setMeta(nameOrProperty, content, { property = false } = {}) {
  if (!content) return;
  const attr = property ? 'property' : 'name';
  let tag = document.querySelector(`meta[${attr}="${nameOrProperty}"]`);
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attr, nameOrProperty);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
}

/** Points the canonical link at `href`, adding the element when absent. */
export function setCanonical(href) {
  if (!href) return;
  let link = document.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

/**
 * Writes one JSON-LD block, replacing the previous one with the same id.
 *
 * `article.js` calls this twice on a page load (article then breadcrumb), and a
 * re-render must replace rather than stack blocks: two `BlogPosting` nodes on
 * one page is a structured-data error, not a richer answer. `<` is escaped so
 * article text containing `</script>` cannot end the element early.
 */
export function setStructuredData(id, data) {
  let script = document.getElementById(id);
  if (!script) {
    script = document.createElement('script');
    script.type = 'application/ld+json';
    script.id = id;
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
}

/** A BreadcrumbList from `[{ name, path }]`, in display order. */
export function breadcrumbData(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}

/**
 * Site-level identity for the home page.
 *
 * The `SearchAction` is what makes Google offer the site's search box inside its
 * own results (the "sitelinks search box"); its `urlTemplate` has to match the
 * library's real search parameter, which is `?search=`.
 */
function websiteData() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    alternateName: `${SITE_NAME} — Learn Computer Science`,
    url: absoluteUrl('/'),
    description: SITE_DESCRIPTION,
    inLanguage: 'en',
    publisher: {
      '@type': 'Organization',
      name: SITE_NAME,
      url: absoluteUrl('/'),
    },
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${absoluteUrl('/articles')}?search={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };
}

/**
 * Applies the page's canonical, social URL and structured data.
 *
 * The article page is deliberately skipped: its canonical carries `?slug=`,
 * which is only known after the article loads, so `article.js` writes it. Doing
 * it here first would briefly publish a canonical pointing at `/article` — the
 * address of no article at all.
 */
export function initPageSeo(page = document.body?.dataset.page || '') {
  if (!page || page === 'article') return;

  const canonical = absoluteUrl(canonicalPath());
  setCanonical(canonical);
  setMeta('og:url', canonical, { property: true });
  setMeta('og:image', absoluteUrl(DEFAULT_OG_IMAGE), { property: true });
  setMeta('twitter:image', absoluteUrl(DEFAULT_OG_IMAGE));

  if (page === 'home') {
    setStructuredData('seo-website', websiteData());
  }

  if (page === 'library') {
    setStructuredData('seo-breadcrumb', breadcrumbData([
      { name: 'Home', path: '/' },
      { name: 'Articles', path: '/articles' },
    ]));
  }

  if (page === 'categories') {
    setStructuredData('seo-breadcrumb', breadcrumbData([
      { name: 'Home', path: '/' },
      { name: 'Categories', path: '/categories' },
    ]));
  }
}

// Module scripts are deferred, so `<body>` exists by the time this runs. Each
// public page declares itself with `data-page` on the body.
initPageSeo();
