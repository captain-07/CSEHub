import { initNavbar } from './navbar.js';
import { getCategories, getTags, getAllPages } from './api/articles.js';
import { friendlyError } from './api.js';
import { escapeHtml, messageStateMarkup } from './renderer.js';

const grid = document.querySelector('#category-grid');
const tagCloud = document.querySelector('#tag-cloud');

const COUNTS_CACHE_KEY = 'csehub-category-counts';
const COUNTS_CACHE_TTL = 10 * 60 * 1000; // ms

const plural = (count, singular, pluralForm) => `${count} ${count === 1 ? singular : pluralForm}`;

/**
 * Per-category article counts, cached in sessionStorage.
 *
 * The tally needs the whole library (~one request per page), so the result is
 * remembered per browser tab for a few minutes — revisits within that window
 * render instantly and re-issuing the request on every navigation is not
 * expected of a browse page.
 */
async function loadCategoryCounts() {
  try {
    const cached = JSON.parse(sessionStorage.getItem(COUNTS_CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.savedAt < COUNTS_CACHE_TTL) {
      return new Map(Object.entries(cached.counts).map(([id, value]) => [Number(id), value]));
    }
  } catch {
    // Corrupt cache is the same as no cache.
  }

  try {
    const articles = await getAllPages('/articles/?ordering=-created_at&is_published=true');
    const counts = {};
    articles.forEach((article) => {
      const id = article.category?.id;
      if (id) counts[id] = (counts[id] || 0) + 1;
    });
    try {
      sessionStorage.setItem(COUNTS_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), counts }));
    } catch {
      // Storage may be full or blocked; the page still works without caching.
    }
    return new Map(Object.entries(counts).map(([id, value]) => [Number(id), value]));
  } catch (error) {
    console.warn('Article counts unavailable', error);
    return null;
  }
}

/**
 * The per-card count line.
 *
 * `counts === null` means the tally never arrived, which is not the same as a
 * category holding no articles. Saying "0 articles" there states something the
 * page does not know, so an em dash is shown instead of a fabricated zero.
 */
function countMarkup(counts, categoryId) {
  if (counts === null) return '<p class="category-count category-count-unknown">—</p>';
  const count = counts.get(categoryId) || 0;
  return `<p class="category-count">${escapeHtml(plural(count, 'article', 'articles'))}</p>`;
}

/**
 * Renders the category grid, with the article count for each category.
 *
 * The counts need the whole library, so the full paginated collection is fetched
 * once (getAllPages) and tallied locally — one sequence of requests rather than
 * one request per category.
 */
function skeletonCategoryMarkup(count = 6) {
  return Array.from({ length: count }, () => `
    <div class="skeleton-category-card" aria-hidden="true">
      <div class="skeleton skeleton-title" style="width: 65%"></div>
      <div class="skeleton skeleton-line" style="width: 40%"></div>
      <div class="skeleton skeleton-line" style="width: 30%; margin-top: auto"></div>
    </div>`).join('');
}

async function loadCategories() {
  grid.innerHTML = skeletonCategoryMarkup(6);

  try {
    // The grid and its counts are independent requests, so they go out
    // together rather than in series — the counts are the slow part here.
    const [categories, counts] = await Promise.all([
      getCategories(),
      loadCategoryCounts().catch(() => null),
    ]);
    if (!categories.length) {
      grid.innerHTML = messageStateMarkup({
        title: 'No categories yet',
        message: 'Categories will appear here once editors create them.',
      });
      return;
    }

    // `null`, not an empty Map: a failed count request has to be
    // distinguishable from a genuine zero, or every category reads "0 articles"
    // as though it were true. See `countMarkup`.

    grid.innerHTML = categories
      .map((category) => `
          <a class="category-card" href="articles.html?category=${encodeURIComponent(category.slug)}">
            <h2>${escapeHtml(category.name)}</h2>
            ${countMarkup(counts, category.id)}
            <span class="text-link">Browse →</span>
          </a>`)
      .join('');
  } catch (error) {
    console.warn('Categories unavailable', error);
    grid.innerHTML = messageStateMarkup({
      title: 'Unable to load categories',
      message: friendlyError(error),
      icon: '\uD83D\uDCE1',
      retry: true,
    });
    grid.querySelector('[data-retry]')?.addEventListener('click', () => loadCategories());
  }
}

/**
 * Renders the tag cloud, grouped by the category each tag belongs to.
 *
 * Tags come back flat with their category nested, so the grouping happens here.
 * Categories are fetched too so the groups follow the same order as the grid
 * above; a tag whose category is somehow absent falls to the end rather than
 * disappearing.
 */
async function loadTags() {
  try {
    const [categories, tags] = await Promise.all([getCategories(), getTags()]);
    if (!tags.length) {
      tagCloud.innerHTML = '';
      document.querySelector('#tags-section')?.setAttribute('hidden', '');
      return;
    }

    const byCategory = new Map();
    tags.forEach((tag) => {
      const slug = tag.category?.slug || '';
      if (!byCategory.has(slug)) {
        byCategory.set(slug, { slug, name: tag.category?.name || 'Uncategorised', tags: [] });
      }
      byCategory.get(slug).tags.push(tag);
    });

    const order = new Map(categories.map((category, index) => [category.slug, index]));
    const groups = [...byCategory.values()].sort(
      (a, b) => (order.get(a.slug) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.slug) ?? Number.MAX_SAFE_INTEGER)
    );

    tagCloud.innerHTML = groups
      .map(
        (group) => `
          <div class="tag-group">
            <h3 class="tag-group-title">${escapeHtml(group.name)}</h3>
            <div class="tag-list">
              ${group.tags
                .map(
                  (tag) =>
                    `<a class="tag" href="articles.html?tag=${encodeURIComponent(tag.slug)}">${escapeHtml(tag.name)}</a>`
                )
                .join('')}
            </div>
          </div>`
      )
      .join('');
  } catch {
    tagCloud.innerHTML = '';
    document.querySelector('#tags-section')?.setAttribute('hidden', '');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initNavbar();
  loadCategories();
  loadTags();
});
