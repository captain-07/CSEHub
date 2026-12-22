/**
 * CSEHub admin panel.
 *
 * Authorization: the `is_admin` value used here comes from `GET /api/me/`
 * (see auth-state.js) — never from local storage, a URL flag, or an email
 * comparison. Hiding the UI is only UX; the API independently enforces
 * `IsAdminUser` on every write.
 *
 * Routing: hash routes keep the panel a single page while still giving each
 * view a real, linkable URL.
 *   #/                     dashboard
 *   #/articles             article list
 *   #/articles/new         create article
 *   #/articles/:id/edit    edit article
 *   #/taxonomy             categories & tags
 *   #/logins               login log and active sessions
 */

import { initNavbar } from './navbar.js';
import { initAuth, getAuthState } from './auth-state.js';
import {
  getArticles, getArticle, getCategories, getTags,
  createArticle, updateArticle, deleteArticle, reindexArticle, generateArticleQuiz,
  getQuizReview, updateQuizQuestion, deleteQuizQuestion,
  createCategory, deleteCategory, createTag, deleteTag,
  uploadImage, uploadPdf, normalizePage,
} from './api/articles.js';
import { apiFetch, friendlyError } from './api.js';
import { getSessions, getSessionSummary } from './api/session.js';
import { getUsers, getUserSummary, banUser, unbanUser } from './api/users.js';
import { getPurchases, getPurchaseSummary } from './api/payments.js';
import {
  renderArticleContent, escapeHtml, safeUrl, formatDate, formatViews, contentToPlainText,
  videoMarkup, highlightSnippets,
} from './renderer.js';
import {
  resolveEditorTools, assertDocumentIsEditable, UnsupportedBlocksError,
} from './editor-tools/registry.js';

const app = document.querySelector('#admin-app');

let editor = null;
let taxonomy = { categories: [], tags: [] };

/** Resolved in renderArticleForm; see editor-tools/registry.js. */
let toolStatus = { tools: {}, available: new Set(), missing: [] };

/* ------------------------------------------------------------- utilities */

/** Editor.js and its tools attach to `window` via classic script tags. */
const EDITOR_VERSION = '2.30.8';

function editorToolsAvailable() {
  return typeof window.EditorJS === 'function';
}

function destroyEditor() {
  if (editor && typeof editor.destroy === 'function') {
    try {
      editor.destroy();
    } catch (error) {
      console.warn('Editor teardown failed', error);
    }
  }
  editor = null;
}

/* --------------------------------------------------- unsaved-changes guard */

/**
 * The article editor holds unsaved work in two places: the form inputs and the
 * Editor.js instance. Losing either is silent — `app.innerHTML` wipes the DOM
 * and the editor's data with it — so both have to mark the view dirty.
 */
let formIsDirty = false;

function markClean() {
  formIsDirty = false;
}

function isDirty() {
  return formIsDirty;
}

/** Watches the form for input after the editor is built. */
function watchFormForChanges(form) {
  form.addEventListener('input', () => {
    formIsDirty = true;
  });
  form.addEventListener('change', () => {
    formIsDirty = true;
  });
}

/** Warn before a reload or tab close discards the article. */
function installUnloadGuard() {
  window.addEventListener('beforeunload', (event) => {
    if (!isDirty()) return undefined;
    event.preventDefault();
    // Browsers show their own wording; a non-empty return value is what opts in.
    event.returnValue = '';
    return '';
  });
}

/**
 * Asks before an in-app route change discards the article.
 *
 * `beforeunload` covers reloads and closing the tab but says nothing about
 * clicking "← All articles", which is an ordinary thing to do mid-edit.
 */
async function confirmDiscard() {
  if (!isDirty()) return true;
  const { confirmed } = await confirmAction({
    title: 'Discard unsaved changes?',
    message: 'This article has changes that have not been saved. Leaving this page will lose them.',
    confirmLabel: 'Discard changes',
    destructive: true,
  });
  return confirmed;
}

/**
 * Renders a status line, optionally as a bulleted list of offending block types.
 * Items are escaped, so this is safe for the tool names reported by the guard.
 */
function statusMessage(text, kind = 'info', items = []) {
  const el = document.querySelector('#admin-status');
  if (!el) return;
  el.className = text ? `alert alert-${kind}` : '';
  if (!text) {
    el.textContent = '';
    return;
  }
  if (items.length) {
    el.innerHTML = `${escapeHtml(text)}<ul class="admin-status-list">${items
      .map((item) => `<li><code>${escapeHtml(item)}</code></li>`)
      .join('')}</ul>`;
    return;
  }
  el.textContent = text;
}


function statCard(label, value) {
  return `<div class="admin-stat"><strong>${escapeHtml(String(value))}</strong><span>${escapeHtml(label)}</span></div>`;
}

function loadingMarkup(message = 'Loading…') {
  return `<div class="loading"><span class="loading-spinner"></span>${escapeHtml(message)}</div>`;
}

function failureMarkup(message) {
  return `
    <div class="empty-state" role="alert">
      <h2>Unable to load</h2>
      <p>${escapeHtml(message)}</p>
      <a class="button button-secondary" href="#/">Back to dashboard</a>
    </div>`;
}

/** Replaces window.confirm so the panel has one consistent confirmation style.
 *
 * Resolves `{ confirmed, value }`. `value` is the trimmed text of the optional
 * `input` field (empty without one), so a caller that only needs the verdict
 * destructures `confirmed`.
 */
function confirmAction({
  title, message, confirmLabel = 'Confirm', destructive = false, input = null,
}) {
  return new Promise((resolve) => {
    const existing = document.querySelector('#confirm-modal');
    if (existing) existing.remove();

    // The trigger regains focus on close, so keyboard users resume where they
    // left off instead of falling to <body>.
    const opener = document.activeElement;

    const inputMarkup = input
      ? `<label class="field">
           <span class="field-label">${escapeHtml(input.label || 'Reason')}</span>
           <input type="text" maxlength="${Number(input.maxLength) || 255}" placeholder="${escapeHtml(input.placeholder || '')}" data-confirm-input />
         </label>`
      : '';

    const modal = document.createElement('div');
    modal.id = 'confirm-modal';
    modal.className = 'modal-backdrop';
    modal.innerHTML = `
      <div class="modal modal-narrow" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div class="modal-body">
          <h2 id="confirm-title">${escapeHtml(title)}</h2>
          <p class="confirm-message">${escapeHtml(message)}</p>
          ${inputMarkup}
          <div class="admin-toolbar">
            <button class="button button-secondary" type="button" data-cancel>Cancel</button>
            <button class="button ${destructive ? 'button-danger' : 'button-primary'}" type="button" data-confirm>${escapeHtml(confirmLabel)}</button>
          </div>
        </div>
      </div>`;

    const close = (confirmed) => {
      const field = modal.querySelector('[data-confirm-input]');
      const value = confirmed && field ? field.value.trim() : '';
      modal.remove();
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
      resolve({ confirmed, value });
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close(false);
      if (event.key === 'Tab') trapFocus(modal, event);
    };

    document.body.appendChild(modal);
    modal.querySelector('[data-cancel]').addEventListener('click', () => close(false));
    modal.querySelector('[data-confirm]').addEventListener('click', () => close(true));
    modal.querySelector('[data-confirm-input]')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        close(true);
      }
    });
    modal.addEventListener('click', (event) => {
      if (event.target === modal) close(false);
    });
    document.addEventListener('keydown', onKey);
    (modal.querySelector('[data-confirm-input]') || modal.querySelector('[data-confirm]')).focus();
  });
}

/**
 * Keeps Tab circulating inside a modal: shifts the browser's default target to
 * the first (or last) focusable element whenever it would leave the container.
 * Modals are appended to <body>, so Tab would otherwise escape into the page.
 */
function trapFocus(modal, event) {
  const focusable = [...modal.querySelectorAll(
    'button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])'
  )].filter((el) => !el.disabled);
  if (!focusable.length) return;

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
}

async function notify(title, message, kind = 'info') {
  const { confirmed } = await confirmAction({ title, message, confirmLabel: 'OK', destructive: kind === 'error' });
  if (confirmed) statusMessage(title, kind === 'error' ? 'error' : 'success');
}

/**
 * Rejects a promise that takes longer than `ms`.
 *
 * `apiFetch` bounds the wait for response headers, but reading the body is
 * unbounded. A long provider call can therefore leave a button disabled after
 * the response has started; this is the ceiling the UI waits on.
 */
function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/* ---------------------------------------------------------------- routing */

/**
 * Resolves the current view from the hash. Unknown routes fall back to the
 * dashboard so a stale bookmark never renders a blank panel.
 */
/**
 * Resets the current view from the hash. Unknown routes fall back to the
 * dashboard so a stale bookmark never renders a blank panel.
 *
 * Leaving the article form is the one transition that can discard work, so it
 * asks first. The hash is restored when the author cancels: setting it has
 * already fired `hashchange`, so the route has to be put back or the panel is
 * left showing the dashboard behind a URL that claims otherwise.
 */
function parseRoute() {
  const path = window.location.hash.replace(/^#\/?/, '');
  const segments = path.split('/').filter(Boolean);

  if (!segments.length) return { view: 'dashboard' };
  if (segments[0] === 'taxonomy' && segments.length === 1) return { view: 'taxonomy' };
  if (segments[0] === 'logins' && segments.length === 1) return { view: 'logins' };
  if (segments[0] === 'users' && segments.length === 1) return { view: 'users' };
  if (segments[0] === 'payments' && segments.length === 1) return { view: 'payments' };

  if (segments[0] === 'articles') {
    if (segments.length === 1) return { view: 'articles' };
    if (segments[1] === 'new' && segments.length === 2) return { view: 'article-form', id: null };
    if (segments[1] && segments[2] === 'edit') return { view: 'article-form', id: segments[1] };
  }

  return { view: 'dashboard' };
}

let currentRoute = null;
let routeSequence = 0;
let pendingStatus = null;

/** Guards against a slow request for a view the user has already navigated away from. */
function routeIsCurrent(route) {
  return currentRoute === route;
}

/** True when both routes address the same article form (possibly re-entered). */
function isSameForm(a, b) {
  return a.view === 'article-form' && b.view === 'article-form' && (a.id ?? null) === (b.id ?? null);
}

async function renderRoute() {
  const route = parseRoute();
  routeSequence += 1;
  currentRoute = `${route.view}:${route.id ?? ''}:${routeSequence}`;

  // Every view replaces `#admin-app`, so the editor instance has to be released
  // here rather than in each renderer. Previously only the taxonomy and form
  // views tore it down, and navigating form → articles left a live Editor.js
  // pointing at a detached DOM node.
  if (route.view !== 'article-form') destroyEditor();

  const renderers = {
    dashboard: renderDashboard,
    articles: renderArticleList,
    taxonomy: renderTaxonomy,
    logins: renderLoginLog,
    users: renderUsers,
    payments: renderPayments,
    'article-form': () => renderArticleForm(route.id),
  };

  const render = renderers[route.view] || renderDashboard;
  await render();
}

/** Used after a save, where the document on screen matches the server again. */
function navigate(hash) {
  markClean();
  if (window.location.hash === hash) {
    renderRoute();
    return;
  }
  window.location.hash = hash;
}

/* ---------------------------------------------------------- data helpers */

async function loadTaxonomy() {
  const [categories, tags] = await Promise.all([getCategories(), getTags()]);
  taxonomy = { categories, tags };
  return taxonomy;
}

/* ---------------------------------------------------------------- guard */

async function guard() {
  await initAuth();
  // initAuth resolves only after the session and profile have settled, so
  // `ready` is true by this point.
  const { user, profile, profileError } = getAuthState();

  if (!user) {
    window.location.href = 'login.html?redirect=' + encodeURIComponent('admin.html');
    return false;
  }

  // A Supabase session with no backend profile means the API rejected the
  // request. Refuse rather than silently showing an empty dashboard.
  if (!profile) {
    app.innerHTML = failureMarkup(
      profileError
        ? `Signed in, but the server could not confirm your account: ${friendlyError(profileError)}`
        : 'The server did not return a profile for this account.'
    );
    return false;
  }

  if (!profile.is_admin) {
    app.innerHTML = `
      <div class="empty-state" role="alert">
        <h2>Admin access required</h2>
        <p>This area is limited to CSEHub editors. Your account is signed in but does not have publishing rights.</p>
        <a class="button button-secondary" href="index.html">Return home</a>
      </div>`;
    return false;
  }

  return true;
}

/** Navigation shared by every admin view. */
function adminNav(active) {
  const link = (hash, label) =>
    `<a class="admin-nav-link${active === label ? ' is-active' : ''}" href="admin.html${hash}"${active === label ? ' aria-current="page"' : ''}>${label}</a>`;

  return `
    <nav class="admin-nav" aria-label="Admin sections">
      ${link('#/', 'Dashboard')}
      ${link('#/articles', 'Articles')}
      ${link('#/articles/new', 'New article')}
      ${link('#/taxonomy', 'Categories & tags')}
      ${link('#/logins', 'Login log')}
      ${link('#/users', 'Users')}
      ${link('#/payments', 'Payments')}
    </nav>`;
}

/* ------------------------------------------------------------ dashboard */

/**
 * Dashboard statistics.
 *
 * The listing endpoint is paginated, so the totals come from a full scan of the
 * collection rather than from one page of results — a dashboard that reports
 * "24 articles" when there are 240 is worse than no dashboard.
 *
 * `mine: true` scopes the panel to the signed-in editor's own articles. The
 * server enforces per-author writes, so listing other people's published work
 * here would offer Edit and Delete buttons that always fail.
 */
async function fetchAllArticles() {
  const collected = [];
  let page = 1;
  let total = 0;

  for (let guard = 0; guard < 25; guard += 1) {
    const payload = normalizePage(await getArticles({ page, ordering: '-created_at', mine: true }));
    collected.push(...payload.results);
    total = payload.count;
    if (!payload.next || payload.results.length === 0) break;
    page += 1;
  }
  return { articles: collected, total };
}

function articleRow(article) {
  const slug = article.slug || '';
  const views = Number(article.view_count) || 0;
  return `
    <tr>
      <td>
        <a class="admin-article-link" href="#/articles/${article.id}/edit">${escapeHtml(article.title)}</a>
        <div class="slug-row">
          <span class="admin-article-slug">/${escapeHtml(slug)}</span>
          ${slug ? `<button type="button" class="copy-slug-btn" data-copy-slug="${escapeHtml(slug)}" title="Copy public link">Copy</button>` : ''}
        </div>
      </td>
      <td>
        <span class="status ${article.is_published ? 'status-published' : 'status-draft'}">
          ${article.is_published ? 'Published' : 'Draft'}
        </span>
        ${article.is_featured ? '<span class="badge badge-featured">Featured</span>' : ''}
      </td>
      <td><span class="admin-category-pill">${escapeHtml(article.category?.name || 'General')}</span></td>
      <td class="admin-views">${escapeHtml(formatViews(views))}</td>
      <td><time class="admin-date">${escapeHtml(formatDate(article.updated_at))}</time></td>
      <td class="admin-actions">
        <a class="button button-secondary" href="#/articles/${article.id}/edit">Edit</a>
        <button class="button button-secondary" type="button" data-toggle="${article.id}" data-published="${article.is_published ? '1' : '0'}">
          ${article.is_published ? 'Unpublish' : 'Publish'}
        </button>
        <button class="button button-danger" type="button" data-delete="${article.id}" data-title="${escapeHtml(article.title)}">Delete</button>
      </td>
    </tr>`;
}

/** Wires the shared edit/publish/delete controls in any table. */
function bindArticleRowActions(root) {
  root.querySelectorAll('[data-toggle]').forEach((el) =>
    el.addEventListener('click', () =>
      runRowAction(el, () => togglePublish(el.dataset.toggle, el.dataset.published === '1'))
    )
  );
  root.querySelectorAll('[data-delete]').forEach((el) =>
    el.addEventListener('click', () => runRowAction(el, () => removeArticle(el.dataset.delete, el.dataset.title)))
  );
  root.querySelectorAll('[data-copy-slug]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const slug = btn.dataset.copySlug;
      const url = `${window.location.origin}/article.html?slug=${encodeURIComponent(slug)}`;
      try {
        await navigator.clipboard.writeText(url);
        btn.textContent = 'Copied!';
        btn.classList.add('is-copied');
      } catch {
        btn.textContent = 'Failed';
      }
      setTimeout(() => {
        btn.textContent = 'Copy';
        btn.classList.remove('is-copied');
      }, 2000);
    });
  });
}

/**
 * Runs a row action with its button disabled until the action settles.
 *
 * These confirm, hit the API and re-render the route, so a second click in that
 * window opened a second dialog and could publish twice. The label is left
 * alone: the confirm dialog is part of this window, and "Working…" behind a
 * question reads as though it had already been answered.
 */
async function runRowAction(button, action) {
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    await action();
  } finally {
    // On success the route has re-rendered and this button is detached.
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

function dashboardMarkup({ articles, total }) {
  const published = articles.filter((a) => a.is_published).length;
  // Read off the same full scan as `total`, so the card cannot disagree with the
  // per-article numbers in the table below it.
  const views = articles.reduce((sum, article) => sum + (Number(article.view_count) || 0), 0);
  const recent = articles.slice(0, 8);

  return `
    ${adminNav('Dashboard')}
    <section class="admin-heading">
      <div>
        <p class="eyebrow">CSEHub publishing</p>
        <h1>Dashboard</h1>
      </div>
      <a class="button button-primary" href="#/articles/new">New article</a>
    </section>

    <div class="admin-quick-actions">
      <a class="button button-primary" href="#/articles/new">+ Write new article</a>
      <a class="button button-secondary" href="#/taxonomy">Manage categories &amp; tags</a>
      <a class="button button-secondary" href="#/logins">View login log</a>
      <a class="button button-secondary" href="#/users">Manage users</a>
      <a class="button button-secondary" href="#/payments">View payments</a>
      <a class="button button-secondary" href="articles.html" target="_blank" rel="noopener">View public library ↗</a>
    </div>

    <section class="admin-stats">
      ${statCard('Total articles', total)}
      ${statCard('Published', published)}
      ${statCard('Drafts', total - published)}
      ${statCard('Categories', taxonomy.categories.length)}
      ${statCard('Total views', views.toLocaleString('en-US'))}
    </section>

    <section class="admin-panel">
      <div class="results-heading">
        <h2>Recent articles</h2>
        <a class="text-link" href="#/articles">Manage all articles →</a>
      </div>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>Title</th><th>Status</th><th>Category</th><th>Views</th><th>Updated</th><th>Actions</th></tr>
          </thead>
          <tbody>${recent.map(articleRow).join('') || '<tr><td colspan="6">No articles yet. Create your first one.</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
}

async function renderDashboard() {
  const route = currentRoute;
  app.innerHTML = loadingMarkup('Loading dashboard…');
  try {
    await loadTaxonomy();
    const { articles, total } = await fetchAllArticles();
    if (!routeIsCurrent(route)) return;
    app.innerHTML = dashboardMarkup({ articles, total });
    bindArticleRowActions(app);
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

async function togglePublish(id, isPublished) {
  const verb = isPublished ? 'unpublish' : 'publish';
  const { confirmed } = await confirmAction({
    title: isPublished ? 'Unpublish this article?' : 'Publish this article?',
    message: isPublished
      ? 'It will no longer be visible to readers or indexed for the AI assistant.'
      : 'It will become publicly visible. Remember to update the AI index afterwards.',
    confirmLabel: isPublished ? 'Unpublish' : 'Publish',
  });
  if (!confirmed) return;

  try {
    await updateArticle(id, { is_published: !isPublished });
    statusMessage(`Article ${verb}ed.`, 'success');
    await renderRoute();
  } catch (error) {
    await notify('Could not change publication state', friendlyError(error), 'error');
  }
}

async function removeArticle(id, title) {
  const { confirmed } = await confirmAction({
    title: 'Delete this article?',
    message: `"${title}" will be permanently removed, including its content. This cannot be undone.`,
    confirmLabel: 'Delete permanently',
    destructive: true,
  });
  if (!confirmed) return;

  try {
    await deleteArticle(id);
    statusMessage('Article deleted.', 'success');
    await renderRoute();
  } catch (error) {
    await notify('Could not delete the article', friendlyError(error), 'error');
  }
}

/* ------------------------------------------------------- article listing */

const LIST_PAGE_SIZE = 20;

function listStateFromQuery() {
  const query = new URLSearchParams(window.location.search);
  const status = query.get('status');
  return {
    search: query.get('q') || '',
    status: ['published', 'draft'].includes(status) ? status : '',
    page: Math.max(1, Number(query.get('page')) || 1),
  };
}

function articleListMarkup({ page, state, total }) {
  const first = (state.page - 1) * LIST_PAGE_SIZE + 1;
  const last = Math.min(state.page * LIST_PAGE_SIZE, total);

  // Preserve the other filters when moving between pages.
  const href = (pageNumber, overrides = {}) => {
    const next = { ...state, ...overrides, page: pageNumber };
    const params = new URLSearchParams();
    if (next.search) params.set('q', next.search);
    if (next.status) params.set('status', next.status);
    if (next.page > 1) params.set('page', String(next.page));
    const query = params.toString();
    return `admin.html${query ? `?${query}` : ''}#/articles`;
  };

  return `
    ${adminNav('Articles')}
    <section class="admin-heading">
      <div>
        <p class="eyebrow">CSEHub publishing</p>
        <h1>Articles</h1>
      </div>
      <a class="button button-primary" href="#/articles/new">New article</a>
    </section>

    <form class="filters admin-filters" id="admin-filters" role="search">
      <label class="search-field">
        <span class="sr-only">Search articles</span>
        <input name="q" type="search" value="${escapeHtml(state.search)}" placeholder="Search by title or excerpt" autocomplete="off" />
      </label>
      <label>
        <span class="sr-only">Status</span>
        <select name="status">
          <option value=""${state.status === '' ? ' selected' : ''}>All statuses</option>
          <option value="published"${state.status === 'published' ? ' selected' : ''}>Published</option>
          <option value="draft"${state.status === 'draft' ? ' selected' : ''}>Drafts</option>
        </select>
      </label>
      <button class="button button-primary" type="submit">Search</button>
    </form>

    <section class="admin-panel">
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>Title</th><th>Status</th><th>Category</th><th>Views</th><th>Updated</th><th>Actions</th></tr>
          </thead>
          <tbody>${page.results.map(articleRow).join('') || '<tr><td colspan="6">No articles match this search.</td></tr>'}</tbody>
        </table>
      </div>
      ${total > LIST_PAGE_SIZE ? `
        <nav class="pagination" aria-label="Article pages">
          ${state.page > 1
            ? `<a class="button button-secondary" href="${href(state.page - 1)}" rel="prev">← Previous</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">← Previous</span>'}
          <span class="pagination-status">Showing ${first}–${last} of ${total}</span>
          ${page.next
            ? `<a class="button button-secondary" href="${href(state.page + 1)}" rel="next">Next →</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">Next →</span>'}
        </nav>` : ''}
    </section>`;
}

async function renderArticleList() {
  const route = currentRoute;
  const state = listStateFromQuery();
  app.innerHTML = loadingMarkup('Loading articles…');

  try {
    const filters = { page: state.page, ordering: '-created_at', mine: true };
    if (state.search) filters.search = state.search;
    if (state.status) filters.is_published = state.status === 'published' ? 'true' : 'false';

    const payload = normalizePage(await getArticles(filters));
    if (!routeIsCurrent(route)) return;

    app.innerHTML = articleListMarkup({ page: payload, state, total: payload.count });
    bindArticleRowActions(app);

    document.querySelector('#admin-filters')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const params = new URLSearchParams();
      if (form.elements.q.value.trim()) params.set('q', form.elements.q.value.trim());
      if (form.elements.status.value) params.set('status', form.elements.status.value);
      const query = params.toString();
      window.location.href = `admin.html${query ? `?${query}` : ''}#/articles`;
    });
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

/* ------------------------------------------------------------- login log */

function loginStateFromQuery() {
  const query = new URLSearchParams(window.location.search);
  const status = query.get('login_status');
  return {
    search: query.get('login_q') || '',
    status: ['active', 'ended'].includes(status) ? status : '',
    page: Math.max(1, Number(query.get('login_page')) || 1),
  };
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function sessionUserMarkup(session) {
  const name = session.display_name || session.username || session.email || 'Unknown user';
  const email = session.email || '';
  // The name links to the account list with this reader already filtered, so
  // "who is online" and "ban this account" are one click apart.
  const href = `admin.html?user_q=${encodeURIComponent(email)}#/users`;
  return `
    <div class="admin-user-cell">
      <strong><a href="${href}">${escapeHtml(name)}</a></strong>
      <small>${escapeHtml(email)}</small>
    </div>`;
}

function sessionStateMarkup(session) {
  if (session.is_active) {
    return '<span class="session-state session-state-active">Active</span>';
  }
  // A row with no logout was a tab that closed (or a token that lapsed); it is
  // not the same fact as a reader pressing "Logout", so the table says which.
  return session.logged_out_at
    ? '<span class="session-state session-state-ended">Signed out</span>'
    : '<span class="session-state session-state-ended">Expired</span>';
}

function sessionIpMarkup(session) {
  return `<span class="session-ip">${escapeHtml(session.ip_address || '—')}</span>`;
}

function sessionDeviceMarkup(session) {
  const agent = session.user_agent || '';
  if (!agent) return '<span class="session-device">Unknown device</span>';
  // The full string is kept in `title`; the cell shows enough to recognise the
  // browser without turning the table into a wall of platform tokens.
  const short = agent.length > 64 ? `${agent.slice(0, 61)}…` : agent;
  return `<span class="session-device" title="${escapeHtml(agent)}">${escapeHtml(short)}</span>`;
}

function sessionTimeMarkup(value) {
  return `<time class="admin-date" datetime="${escapeHtml(value || '')}">${escapeHtml(formatDateTime(value))}</time>`;
}

function activeSessionRow(session) {
  return `
    <tr>
      <td>${sessionUserMarkup(session)}</td>
      <td>${sessionTimeMarkup(session.logged_in_at)}</td>
      <td>${sessionTimeMarkup(session.last_seen_at)}</td>
      <td>${sessionIpMarkup(session)}</td>
      <td>${sessionDeviceMarkup(session)}</td>
    </tr>`;
}

function sessionHistoryRow(session) {
  return `
    <tr>
      <td>${sessionUserMarkup(session)}</td>
      <td>${sessionStateMarkup(session)}</td>
      <td>${sessionTimeMarkup(session.logged_in_at)}</td>
      <td>${sessionTimeMarkup(session.logged_out_at)}</td>
      <td class="admin-duration">${escapeHtml(formatDuration(session.duration_seconds))}</td>
      <td>${sessionIpMarkup(session)}</td>
      <td>${sessionDeviceMarkup(session)}</td>
    </tr>`;
}

function loginLogMarkup({ summary, active, page, state, total }) {
  const first = (state.page - 1) * LIST_PAGE_SIZE + 1;
  const last = Math.min(state.page * LIST_PAGE_SIZE, total);

  // Same query-param convention as the article list, prefixed so the two views
  // can share one URL without reading each other's page number.
  const href = (pageNumber) => {
    const params = new URLSearchParams();
    if (state.search) params.set('login_q', state.search);
    if (state.status) params.set('login_status', state.status);
    if (pageNumber > 1) params.set('login_page', String(pageNumber));
    const query = params.toString();
    return `admin.html${query ? `?${query}` : ''}#/logins`;
  };

  const activeRows = active.results.map(activeSessionRow).join('')
    || '<tr><td colspan="5">Nobody is signed in right now.</td></tr>';

  return `
    ${adminNav('Login log')}
    <section class="admin-heading">
      <div>
        <p class="eyebrow">CSEHub accounts</p>
        <h1>Login log</h1>
      </div>
      <button class="button button-secondary" type="button" id="refresh-logins">Refresh</button>
    </section>

    <section class="admin-stats">
      ${statCard('Active sessions', summary.active)}
      ${statCard('Logins today', summary.logins_today)}
      ${statCard('Total sessions', summary.total)}
    </section>

    <section class="admin-panel">
      <div class="results-heading">
        <h2>Active sessions</h2>
        <span class="admin-note">Seen in the last ${escapeHtml(String(summary.active_window_minutes))} minutes</span>
      </div>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>User</th><th>Signed in</th><th>Last seen</th><th>IP</th><th>Device</th></tr>
          </thead>
          <tbody>${activeRows}</tbody>
        </table>
      </div>
      ${summary.active > active.results.length
        ? `<p class="admin-note">Showing the ${active.results.length} most recently active of ${escapeHtml(String(summary.active))}.</p>`
        : ''}
    </section>

    <section class="admin-panel">
      <h2>Login history</h2>
      <form class="filters admin-filters" id="login-filters" role="search">
        <label class="search-field">
          <span class="sr-only">Search users</span>
          <input name="q" type="search" value="${escapeHtml(state.search)}" placeholder="Search by name, username or email" autocomplete="off" />
        </label>
        <label>
          <span class="sr-only">Session status</span>
          <select name="status">
            <option value=""${state.status === '' ? ' selected' : ''}>All sessions</option>
            <option value="active"${state.status === 'active' ? ' selected' : ''}>Active</option>
            <option value="ended"${state.status === 'ended' ? ' selected' : ''}>Ended</option>
          </select>
        </label>
        <button class="button button-primary" type="submit">Filter</button>
      </form>

      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>User</th><th>Status</th><th>Signed in</th><th>Signed out</th><th>Duration</th><th>IP</th><th>Device</th></tr>
          </thead>
          <tbody>${page.results.map(sessionHistoryRow).join('') || '<tr><td colspan="7">No sign-ins match this filter.</td></tr>'}</tbody>
        </table>
      </div>

      ${total > LIST_PAGE_SIZE ? `
        <nav class="pagination" aria-label="Login history pages">
          ${state.page > 1
            ? `<a class="button button-secondary" href="${href(state.page - 1)}" rel="prev">← Previous</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">← Previous</span>'}
          <span class="pagination-status">Showing ${first}–${last} of ${total}</span>
          ${page.next
            ? `<a class="button button-secondary" href="${href(state.page + 1)}" rel="next">Next →</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">Next →</span>'}
        </nav>` : ''}
    </section>`;
}

async function renderLoginLog() {
  const route = currentRoute;
  const state = loginStateFromQuery();
  app.innerHTML = loadingMarkup('Loading login activity…');

  try {
    const filters = { page: state.page };
    if (state.status) filters.status = state.status;
    if (state.search) filters.search = state.search;

    const [summary, activePage, historyPage] = await Promise.all([
      getSessionSummary(),
      getSessions({ status: 'active' }),
      getSessions(filters),
    ]);
    if (!routeIsCurrent(route)) return;

    const page = normalizePage(historyPage);
    app.innerHTML = loginLogMarkup({
      summary,
      active: normalizePage(activePage),
      page,
      state,
      total: page.count,
    });

    document.querySelector('#login-filters')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const params = new URLSearchParams();
      const search = form.elements.q.value.trim();
      const status = form.elements.status.value;
      if (search) params.set('login_q', search);
      if (status) params.set('login_status', status);
      const query = params.toString();
      window.location.href = `admin.html${query ? `?${query}` : ''}#/logins`;
    });

    document.querySelector('#refresh-logins')?.addEventListener('click', () => renderRoute());
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

/* ------------------------------------------------------------- user admin */

function userStateFromQuery() {
  const query = new URLSearchParams(window.location.search);
  const status = query.get('user_status');
  return {
    search: query.get('user_q') || '',
    status: ['active', 'banned'].includes(status) ? status : '',
    page: Math.max(1, Number(query.get('user_page')) || 1),
  };
}

function userRoleMarkup(user) {
  return user.is_admin
    ? '<span class="user-role user-role-admin">Admin</span>'
    : '<span class="user-role">Reader</span>';
}

function userStatusMarkup(user) {
  if (user.is_banned) {
    const when = user.banned_at
      ? ` title="Banned ${escapeHtml(formatDateTime(user.banned_at))}"`
      : '';
    return `<span class="user-state user-state-banned"${when}>Banned</span>`;
  }
  return '<span class="user-state user-state-active">Active</span>';
}

function userActionMarkup(user) {
  // Staff are refused by the server too; hiding the button keeps the reason
  // from reading like a failed click.
  if (user.is_admin) return '<span class="admin-note">Staff</span>';
  if (user.is_banned) {
    return `<button class="button button-secondary" type="button" data-unban-user="${user.id}" data-name="${escapeHtml(user.display_name || user.username || user.email)}">Unban</button>`;
  }
  return `<button class="button button-danger" type="button" data-ban-user="${user.id}" data-name="${escapeHtml(user.display_name || user.username || user.email)}">Ban</button>`;
}

function userRow(user) {
  const name = user.display_name || user.username || user.email || 'Unknown user';
  const reason = user.is_banned && user.ban_reason
    ? `<small class="user-ban-reason">${escapeHtml(user.ban_reason)}</small>`
    : '';
  return `
    <tr>
      <td>
        <div class="admin-user-cell">
          <strong>${escapeHtml(name)}</strong>
          <small>${escapeHtml(user.email || '')}</small>
          ${reason}
        </div>
      </td>
      <td>${userRoleMarkup(user)}</td>
      <td>${userStatusMarkup(user)}</td>
      <td>${sessionTimeMarkup(user.last_seen_at)}</td>
      <td>${sessionTimeMarkup(user.date_joined)}</td>
      <td>${userActionMarkup(user)}</td>
    </tr>`;
}

function usersMarkup({ summary, page, state, total }) {
  const first = (state.page - 1) * LIST_PAGE_SIZE + 1;
  const last = Math.min(state.page * LIST_PAGE_SIZE, total);

  const href = (pageNumber) => {
    const params = new URLSearchParams();
    if (state.search) params.set('user_q', state.search);
    if (state.status) params.set('user_status', state.status);
    if (pageNumber > 1) params.set('user_page', String(pageNumber));
    const query = params.toString();
    return `admin.html${query ? `?${query}` : ''}#/users`;
  };

  return `
    ${adminNav('Users')}
    <section class="admin-heading">
      <div>
        <p class="eyebrow">CSEHub accounts</p>
        <h1>Users</h1>
      </div>
      <button class="button button-secondary" type="button" id="refresh-users">Refresh</button>
    </section>

    <section class="admin-stats">
      ${statCard('Total accounts', summary.total)}
      ${statCard('Banned', summary.banned)}
      ${statCard('Staff', summary.admins)}
    </section>

    <section class="admin-panel">
      <form class="filters admin-filters" id="user-filters" role="search">
        <label class="search-field">
          <span class="sr-only">Search accounts</span>
          <input name="q" type="search" value="${escapeHtml(state.search)}" placeholder="Search by name, username or email" autocomplete="off" />
        </label>
        <label>
          <span class="sr-only">Account status</span>
          <select name="status">
            <option value=""${state.status === '' ? ' selected' : ''}>All accounts</option>
            <option value="active"${state.status === 'active' ? ' selected' : ''}>Active</option>
            <option value="banned"${state.status === 'banned' ? ' selected' : ''}>Banned</option>
          </select>
        </label>
        <button class="button button-primary" type="submit">Filter</button>
      </form>

      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>User</th><th>Role</th><th>Status</th><th>Last seen</th><th>Joined</th><th>Actions</th></tr>
          </thead>
          <tbody>${page.results.map(userRow).join('') || '<tr><td colspan="6">No accounts match this filter.</td></tr>'}</tbody>
        </table>
      </div>

      ${total > LIST_PAGE_SIZE ? `
        <nav class="pagination" aria-label="User pages">
          ${state.page > 1
            ? `<a class="button button-secondary" href="${href(state.page - 1)}" rel="prev">← Previous</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">← Previous</span>'}
          <span class="pagination-status">Showing ${first}–${last} of ${total}</span>
          ${page.next
            ? `<a class="button button-secondary" href="${href(state.page + 1)}" rel="next">Next →</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">Next →</span>'}
        </nav>` : ''}
    </section>`;
}

async function banUserAccount(id, name) {
  const { confirmed, value } = await confirmAction({
    title: `Ban ${name}?`,
    message: 'They are signed out immediately and cannot use the site until you unban them. Their login history is kept.',
    confirmLabel: 'Ban account',
    destructive: true,
    input: {
      label: 'Reason (optional)',
      placeholder: 'e.g. spam or abusive comments',
      maxLength: 255,
    },
  });
  if (!confirmed) return;

  try {
    await banUser(id, value);
    statusMessage(`${name} has been banned.`, 'success');
    await renderRoute();
  } catch (error) {
    await notify('Could not ban this account', friendlyError(error), 'error');
  }
}

async function unbanUserAccount(id, name) {
  const { confirmed } = await confirmAction({
    title: `Unban ${name}?`,
    message: 'They will be able to sign in and use the site again.',
    confirmLabel: 'Unban',
  });
  if (!confirmed) return;

  try {
    await unbanUser(id);
    statusMessage(`${name} has been unbanned.`, 'success');
    await renderRoute();
  } catch (error) {
    await notify('Could not unban this account', friendlyError(error), 'error');
  }
}

async function renderUsers() {
  const route = currentRoute;
  const state = userStateFromQuery();
  app.innerHTML = loadingMarkup('Loading accounts…');

  try {
    const filters = { page: state.page };
    if (state.status) filters.status = state.status;
    if (state.search) filters.search = state.search;

    const [summary, usersPage] = await Promise.all([
      getUserSummary(),
      getUsers(filters),
    ]);
    if (!routeIsCurrent(route)) return;

    const page = normalizePage(usersPage);
    app.innerHTML = usersMarkup({ summary, page, state, total: page.count });

    document.querySelector('#user-filters')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const params = new URLSearchParams();
      const search = form.elements.q.value.trim();
      const status = form.elements.status.value;
      if (search) params.set('user_q', search);
      if (status) params.set('user_status', status);
      const query = params.toString();
      window.location.href = `admin.html${query ? `?${query}` : ''}#/users`;
    });

    document.querySelector('#refresh-users')?.addEventListener('click', () => renderRoute());

    app.querySelectorAll('[data-ban-user]').forEach((button) => {
      button.addEventListener('click', () => banUserAccount(button.dataset.banUser, button.dataset.name));
    });
    app.querySelectorAll('[data-unban-user]').forEach((button) => {
      button.addEventListener('click', () => unbanUserAccount(button.dataset.unbanUser, button.dataset.name));
    });
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

/* -------------------------------------------------------------- payments */

function paymentStateFromQuery() {
  const query = new URLSearchParams(window.location.search);
  const status = query.get('payment_status');
  return {
    search: query.get('payment_q') || '',
    status: ['paid', 'failed', 'refunded'].includes(status) ? status : '',
    page: Math.max(1, Number(query.get('payment_page')) || 1),
  };
}

function formatMoney(paise, currency = 'INR') {
  const amount = (Number(paise) || 0) / 100;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency || 'INR',
    }).format(amount);
  } catch {
    return amount.toFixed(2);
  }
}

function paymentStatusMarkup(purchase) {
  switch (purchase.status) {
    case 'paid':
      return '<span class="badge badge-paid">Paid</span>';
    case 'failed':
      return '<span class="badge badge-failed">Failed</span>';
    case 'refunded':
      return '<span class="badge badge-refunded">Refunded</span>';
    default:
      return '<span class="badge badge-open">Open</span>';
  }
}

function paymentIdMarkup(purchase) {
  const id = purchase.provider_payment_id;
  if (!id) return '<span class="payment-id">—</span>';
  // The full id is kept in `title`; the cell shows enough to recognise a
  // payment without letting one column set the table's width.
  const short = id.length > 20 ? `${id.slice(0, 18)}…` : id;
  return `<span class="payment-id" title="${escapeHtml(id)}">${escapeHtml(short)}</span>`;
}

function paymentBuyerMarkup(purchase) {
  const name = purchase.user_display_name || purchase.user_username || purchase.user_email;
  return `
    <div class="admin-user-cell">
      <strong>${escapeHtml(name)}</strong>
      <small>${escapeHtml(purchase.user_email || '')}</small>
    </div>`;
}

function purchaseRow(purchase) {
  return `
    <tr>
      <td>${sessionTimeMarkup(purchase.created_at)}</td>
      <td>${paymentBuyerMarkup(purchase)}</td>
      <td>
        <div class="admin-user-cell">
          <strong>${escapeHtml(purchase.article_title || 'Unknown article')}</strong>
          <small>${escapeHtml(purchase.article_slug || '')}</small>
        </div>
      </td>
      <td class="payment-amount">${escapeHtml(formatMoney(purchase.amount_paise, purchase.currency))}</td>
      <td>${paymentStatusMarkup(purchase)}</td>
      <td>${paymentIdMarkup(purchase)}</td>
      <td>
        <button class="button button-secondary button-sm" type="button" data-purchase-details="${purchase.id}">Details</button>
      </td>
    </tr>`;
}

function paymentsMarkup({ summary, page, state, total }) {
  const first = (state.page - 1) * LIST_PAGE_SIZE + 1;
  const last = Math.min(state.page * LIST_PAGE_SIZE, total);

  const href = (pageNumber) => {
    const params = new URLSearchParams();
    if (state.search) params.set('payment_q', state.search);
    if (state.status) params.set('payment_status', state.status);
    if (pageNumber > 1) params.set('payment_page', String(pageNumber));
    const query = params.toString();
    return `admin.html${query ? `?${query}` : ''}#/payments`;
  };

  return `
    ${adminNav('Payments')}
    <section class="admin-heading">
      <div>
        <p class="eyebrow">CSEHub revenue</p>
        <h1>Payments</h1>
      </div>
      <button class="button button-secondary" type="button" id="refresh-payments">Refresh</button>
    </section>

    <section class="admin-stats">
      ${statCard('Collected', formatMoney(summary.paid_amount_paise))}
      ${statCard('Paid transactions', summary.paid)}
      ${statCard('Refunded', formatMoney(summary.refunded_amount_paise))}
      ${statCard('Failed', summary.failed)}
    </section>

    <section class="admin-panel">
      <div class="results-heading">
        <h2>Transaction log</h2>
        <span class="admin-note">${escapeHtml(String(summary.total))} transaction(s) recorded</span>
      </div>

      <form class="filters admin-filters" id="payment-filters" role="search">
        <label class="search-field">
          <span class="sr-only">Search transactions</span>
          <input name="q" type="search" value="${escapeHtml(state.search)}" placeholder="Search buyer, article, order id or receipt" autocomplete="off" />
        </label>
        <label>
          <span class="sr-only">Payment status</span>
          <select name="status">
            <option value=""${state.status === '' ? ' selected' : ''}>All statuses</option>
            <option value="paid"${state.status === 'paid' ? ' selected' : ''}>Paid</option>
            <option value="failed"${state.status === 'failed' ? ' selected' : ''}>Failed</option>
            <option value="refunded"${state.status === 'refunded' ? ' selected' : ''}>Refunded</option>
          </select>
        </label>
        <button class="button button-primary" type="submit">Filter</button>
      </form>

      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr><th>Date</th><th>Buyer</th><th>Article</th><th>Amount</th><th>Status</th><th>Payment</th><th>Actions</th></tr>
          </thead>
          <tbody>${page.results.map(purchaseRow).join('') || '<tr><td colspan="7">No transactions match this filter.</td></tr>'}</tbody>
        </table>
      </div>

      ${total > LIST_PAGE_SIZE ? `
        <nav class="pagination" aria-label="Transaction pages">
          ${state.page > 1
            ? `<a class="button button-secondary" href="${href(state.page - 1)}" rel="prev">← Previous</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">← Previous</span>'}
          <span class="pagination-status">Showing ${first}–${last} of ${total}</span>
          ${page.next
            ? `<a class="button button-secondary" href="${href(state.page + 1)}" rel="next">Next →</a>`
            : '<span class="button button-secondary is-disabled" aria-disabled="true">Next →</span>'}
        </nav>` : ''}
    </section>`;
}

function paymentCode(value) {
  return value
    ? `<code class="payment-code">${escapeHtml(value)}</code>`
    : '<span class="payment-id">—</span>';
}

function purchaseDetailsMarkup(purchase) {
  const buyer = purchase.user_display_name || purchase.user_username || purchase.user_email;
  const item = (label, value) => `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`;

  return `
    <dl class="payment-details">
      ${item('Status', paymentStatusMarkup(purchase))}
      ${item('Buyer', `<strong>${escapeHtml(buyer)}</strong><br><span class="payment-muted">${escapeHtml(purchase.user_email || '')}</span>`)}
      ${item('Article', `<strong>${escapeHtml(purchase.article_title || 'Unknown article')}</strong><br><span class="payment-muted">/${escapeHtml(purchase.article_slug || '')}</span>`)}
      ${item('Amount', `<strong>${escapeHtml(formatMoney(purchase.amount_paise, purchase.currency))}</strong> <span class="payment-muted">(${escapeHtml(String(purchase.amount_paise))} paise)</span>`)}
      ${item('Currency', escapeHtml(purchase.currency || ''))}
      ${item('Provider', escapeHtml(purchase.provider || ''))}
      ${item('Order ID', paymentCode(purchase.provider_order_id))}
      ${item('Payment ID', paymentCode(purchase.provider_payment_id))}
      ${item('Receipt', paymentCode(purchase.receipt))}
      ${item('Contact', purchase.contact ? escapeHtml(purchase.contact) : '—')}
      ${item('Created', escapeHtml(formatDateTime(purchase.created_at)))}
      ${item('Paid', purchase.paid_at ? escapeHtml(formatDateTime(purchase.paid_at)) : '—')}
    </dl>`;
}

function openPurchaseDetails(purchase) {
  document.querySelector('#purchase-detail-modal')?.remove();

  const opener = document.activeElement;
  const modal = document.createElement('div');
  modal.id = 'purchase-detail-modal';
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal modal-payment" role="dialog" aria-modal="true" aria-labelledby="purchase-detail-title">
      <header class="modal-head">
        <div>
          <p class="eyebrow">Payment details</p>
          <h2 id="purchase-detail-title">Transaction #${escapeHtml(String(purchase.id))}</h2>
        </div>
        <button class="button button-secondary button-sm" type="button" data-close>Close</button>
      </header>
      <div class="modal-body">${purchaseDetailsMarkup(purchase)}</div>
    </div>`;

  document.body.appendChild(modal);
  document.body.style.overflow = 'hidden';

  const close = () => {
    modal.remove();
    document.removeEventListener('keydown', onKey);
    if (!document.querySelector('.modal-backdrop')) document.body.style.overflow = '';
    opener?.focus?.();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
    if (event.key === 'Tab') trapFocus(modal, event);
  };

  modal.addEventListener('click', (event) => {
    if (event.target === modal || event.target.closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  modal.querySelector('[data-close]').focus();
}

async function renderPayments() {
  const route = currentRoute;
  const state = paymentStateFromQuery();
  app.innerHTML = loadingMarkup('Loading transactions…');

  try {
    const filters = { page: state.page };
    if (state.status) filters.status = state.status;
    if (state.search) filters.search = state.search;

    const [summary, purchasesPage] = await Promise.all([
      getPurchaseSummary(),
      getPurchases(filters),
    ]);
    if (!routeIsCurrent(route)) return;

    const page = normalizePage(purchasesPage);
    app.innerHTML = paymentsMarkup({ summary, page, state, total: page.count });

    document.querySelector('#payment-filters')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const params = new URLSearchParams();
      const search = form.elements.q.value.trim();
      const status = form.elements.status.value;
      if (search) params.set('payment_q', search);
      if (status) params.set('payment_status', status);
      const query = params.toString();
      window.location.href = `admin.html${query ? `?${query}` : ''}#/payments`;
    });

    document.querySelector('#refresh-payments')?.addEventListener('click', () => renderRoute());

    app.querySelectorAll('[data-purchase-details]').forEach((button) => {
      button.addEventListener('click', () => {
        const purchase = page.results.find(
          (row) => String(row.id) === button.dataset.purchaseDetails
        );
        if (purchase) openPurchaseDetails(purchase);
      });
    });
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

/* ---------------------------------------------------------- taxonomy mgmt */

function taxonomyMarkup() {
  const categoryRows = taxonomy.categories
    .map(
      (category) => `
      <li class="taxonomy-item">
        <span>${escapeHtml(category.name)} <code>/${escapeHtml(category.slug)}</code></span>
        <button class="button button-danger" type="button" data-delete-category="${category.id}" data-name="${escapeHtml(category.name)}">Delete</button>
      </li>`
    )
    .join('');

  const tagRows = taxonomy.tags
    .map(
      (tag) => `
      <li class="taxonomy-item">
        <span>${escapeHtml(tag.name)} <code>/${escapeHtml(tag.slug)}</code> <span class="taxonomy-meta">${escapeHtml(tag.category?.name || 'Uncategorised')}</span></span>
        <button class="button button-danger" type="button" data-delete-tag="${tag.id}" data-name="${escapeHtml(tag.name)}">Delete</button>
      </li>`
    )
    .join('');

  const categoryOptions = taxonomy.categories.length
    ? taxonomy.categories
        .map((category) => `<option value="${category.id}">${escapeHtml(category.name)}</option>`)
        .join('')
    : '<option value="">No categories yet</option>';

  return `
    ${adminNav('Categories & tags')}
    <section class="admin-heading">
      <div><p class="eyebrow">CSEHub publishing</p><h1>Categories &amp; Tags</h1></div>
      <a class="button button-secondary" href="#/">← Back to dashboard</a>
    </section>

    <div class="admin-two-col">
      <section class="admin-panel">
        <h2>Categories</h2>
        <form class="admin-inline-form" id="category-form">
          <div class="field">
            <label for="category-name">New category</label>
            <input class="input" id="category-name" name="name" required placeholder="Data Structures" />
            <span class="field-hint">The URL slug is generated automatically.</span>
          </div>
          <button class="button button-primary" type="submit">Add category</button>
        </form>
        <ul class="taxonomy-list">${categoryRows || '<li class="admin-note">No categories yet.</li>'}</ul>
      </section>

      <section class="admin-panel">
        <h2>Tags</h2>
        <form class="admin-inline-form" id="tag-form">
          <div class="field">
            <label for="tag-name">New tag</label>
            <input class="input" id="tag-name" name="name" required placeholder="Big O" />
            <span class="field-hint">Lightweight labels for filtering.</span>
          </div>
          <div class="field">
            <label for="tag-category">Category</label>
            <select class="select" id="tag-category" name="category" required>${categoryOptions}</select>
            <span class="field-hint">Every tag belongs to one category.</span>
          </div>
          <button class="button button-primary" type="submit">Add tag</button>
        </form>
        <ul class="taxonomy-list">${tagRows || '<li class="admin-note">No tags yet.</li>'}</ul>
      </section>
    </div>`;
}

async function renderTaxonomy() {
  const route = currentRoute;
  destroyEditor();
  app.innerHTML = loadingMarkup('Loading taxonomy…');
  try {
    await loadTaxonomy();
    if (!routeIsCurrent(route)) return;
    app.innerHTML = taxonomyMarkup();
    statusMessage('');

    const bindCreate = (formId, create, label, extraFields) => {
      document.querySelector(formId)?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.target;
        const submit = form.querySelector('button[type="submit"]');
        const input = form.elements.name;
        const name = input.value.trim();
        if (!name || submit?.disabled) return;
        // `extraFields` may return null to abort (e.g. a missing category).
        const extra = extraFields ? await extraFields(form) : {};
        if (extra === null) return;
        if (submit) {
          submit.disabled = true;
          submit.setAttribute('aria-busy', 'true');
        }
        try {
          await create({ name, slug: slugify(name), ...extra });
          input.value = '';
          statusMessage(`${label} "${name}" created.`, 'success');
          await renderRoute();
        } catch (error) {
          await notify(`Could not create the ${label.toLowerCase()}`, friendlyError(error), 'error');
        } finally {
          // Success re-rendered the page, which detached this button.
          if (submit?.isConnected) {
            submit.disabled = false;
            submit.removeAttribute('aria-busy');
          }
        }
      });
    };

    bindCreate('#category-form', createCategory, 'Category');
    // A tag must be filed under a category, so its form carries a selector and
    // refuses to submit without one.
    bindCreate('#tag-form', createTag, 'Tag', async (form) => {
      const categoryId = form.elements.category.value;
      if (!categoryId) {
        await notify('Choose a category', 'Every tag belongs to a category.', 'error');
        return null;
      }
      return { category_id: Number(categoryId) };
    });

    app.querySelectorAll('[data-delete-category]').forEach((el) =>
      el.addEventListener('click', () =>
        runRowAction(el, () => removeTaxonomy('category', el.dataset.deleteCategory, el.dataset.name))
      )
    );
    app.querySelectorAll('[data-delete-tag]').forEach((el) =>
      el.addEventListener('click', () =>
        runRowAction(el, () => removeTaxonomy('tag', el.dataset.deleteTag, el.dataset.name))
      )
    );
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

async function removeTaxonomy(kind, id, name) {
  const message = kind === 'category'
    ? `"${name}" will be removed and its articles become uncategorised. A category that still has tags cannot be deleted.`
    : `"${name}" will be removed. Articles using it simply lose that tag.`;
  const { confirmed } = await confirmAction({
    title: `Delete this ${kind}?`,
    message,
    confirmLabel: 'Delete',
    destructive: true,
  });
  if (!confirmed) return;

  try {
    if (kind === 'category') await deleteCategory(id);
    else await deleteTag(id);
    statusMessage(`${kind === 'category' ? 'Category' : 'Tag'} deleted.`, 'success');
    await renderRoute();
  } catch (error) {
    await notify(`Could not delete the ${kind}`, friendlyError(error), 'error');
  }
}

function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/* ---------------------------------------------------------- article form */

function articleFormMarkup(article) {
  const selectedTags = new Set((article?.tags || []).map((tag) => tag.id));

  const categoryOptions = [
    '<option value="">— No category —</option>',
    ...taxonomy.categories.map(
      (category) =>
        `<option value="${category.id}" ${article?.category?.id === category.id ? 'selected' : ''}>${escapeHtml(category.name)}</option>`
    ),
  ].join('');

  // Tags are grouped by their category, matching the rest of the site. An
  // article may still carry tags from any category — the grouping is only for
  // finding a tag in a long list.
  const tagsByCategory = new Map();
  taxonomy.tags.forEach((tag) => {
    const key = tag.category?.id ?? '';
    if (!tagsByCategory.has(key)) {
      tagsByCategory.set(key, { name: tag.category?.name || 'Uncategorised', tags: [] });
    }
    tagsByCategory.get(key).tags.push(tag);
  });

  const tagOptions = [...tagsByCategory.values()]
    .map(
      (group) =>
        `<optgroup label="${escapeHtml(group.name)}">${group.tags
          .map(
            (tag) =>
              `<option value="${tag.id}" ${selectedTags.has(tag.id) ? 'selected' : ''}>${escapeHtml(tag.name)}</option>`
          )
          .join('')}</optgroup>`
    )
    .join('');

  const excerpt = article?.excerpt || contentToPlainText(article?.content, 180);

  // The slug and the excerpt are both derived on creation — the server slugs the
  // title (and disambiguates a collision to `-2`), and `collectPayload` builds
  // the excerpt from the body — so neither is asked for on a new article. They
  // stay editable after the first save, where they earn their place: a slug can
  // only be corrected here, and the derived excerpt is a 180-character cut that
  // usually lands mid-sentence.
  return `
    ${adminNav(article ? 'Articles' : 'New article')}
    <div class="admin-editor-wrap">
      <header class="admin-editor-topbar">
        <div class="admin-editor-topbar-left">
          <a class="button button-secondary button-sm" href="#/articles">← All articles</a>
          <span class="admin-editor-status-pill ${article?.is_published ? 'is-published' : 'is-draft'}">
            ${article?.is_published ? 'Published' : 'Draft'}
          </span>
        </div>
        <div class="admin-editor-topbar-center">
          <div class="editor-metric-badge" id="editor-metrics">
            <span id="metric-word-count">0 words</span> · <span id="metric-read-time">1 min read</span>
          </div>
          <div class="editor-save-indicator" id="editor-save-indicator">
            <span class="save-status-dot"></span>
            <span id="save-status-text">Draft ready</span>
          </div>
        </div>
        <div class="admin-editor-topbar-right">
          <button class="button button-secondary button-sm" type="button" id="preview-btn">Preview</button>
          ${article?.is_published ? '<button class="button button-secondary button-sm" type="button" id="reindex-btn">Update AI index</button>' : ''}
          <button class="button button-primary button-sm" type="submit" id="save-btn" form="article-form">${article ? 'Save changes' : 'Create article'}</button>
          <button class="button button-secondary button-sm" type="button" id="toggle-sidebar-btn" aria-label="Toggle settings">Settings ⚙️</button>
        </div>
      </header>

      <div class="draft-recovery-banner" id="draft-banner" hidden>
        <span>You have an unsaved local draft from <strong id="draft-saved-at"></strong>.</span>
        <div class="draft-actions">
          <button type="button" class="button button-sm button-primary" id="btn-restore-draft">Restore draft</button>
          <button type="button" class="button button-sm button-secondary" id="btn-discard-draft">Discard</button>
        </div>
      </div>

      <form id="article-form" novalidate>
        <div class="admin-editor-workspace">
          <div class="admin-editor-main">
            <div class="title-field-wrap">
              <label class="field-label" for="f-title">Article Title<span class="field-required" aria-hidden="true">*</span></label>
              <input class="input admin-editor-title-input" id="f-title" name="title" required value="${escapeHtml(article?.title || '')}" placeholder="Article Title…" autocomplete="off" />
              <!-- The URL a save would produce, before it is produced. The
                   server's answer is authoritative: a taken slug gets a numeric
                   suffix. Do not put backticks in this comment: it sits inside a
                   template literal, and one would end the string early. -->
              <div class="slug-preview" id="slug-preview" hidden>
                <span class="slug-preview-label">Public URL</span>
                <code class="slug-preview-url" id="slug-preview-url"></code>
                <span class="slug-preview-status" id="slug-preview-status" role="status"></span>
              </div>
            </div>

            <div class="field">
              <div class="editor-field-head">
                <label class="field-label">Content<span class="field-required" aria-hidden="true">*</span><span class="sr-only">required</span></label>
                <button type="button" class="button button-secondary button-sm" id="add-pdf-btn" title="Append a PDF attachment block to the article body">+ Add PDF attachment</button>
              </div>
              <div id="editorjs" class="editor-holder"></div>
            </div>

            <div class="editor-shortcuts-hint">
              <span><strong>Tab</strong> indent code</span> · <span><strong>Shift+Tab</strong> unindent</span> · <span><strong>Shift+Enter</strong> soft break</span> · <span><strong>Esc</strong> blur code block</span>
            </div>
          </div>

          <aside class="admin-editor-sidebar">
            <div class="inspector-card">
              <h3 class="inspector-title">${article ? 'Publication &amp; URL' : 'Publication'}</h3>
              ${article ? `
              <div class="field">
                <label for="f-slug">URL Slug</label>
                <div class="slug-input-group">
                  <input class="input" id="f-slug" name="slug" value="${escapeHtml(article.slug || '')}" placeholder="generated-from-title" />
                  <button class="button button-secondary button-sm slug-btn" type="button" id="btn-auto-slug" title="Auto-generate slug from title">Auto</button>
                </div>
                <span class="field-hint">Public route: /article.html?slug=...</span>
              </div>
              ` : ''}

              <div class="check-row-group">
                <label class="check-row">
                  <input type="checkbox" name="is_published" ${article?.is_published ? 'checked' : ''} />
                  <span>Published — visible to everyone</span>
                </label>
                <label class="check-row">
                  <input type="checkbox" name="is_featured" ${article?.is_featured ? 'checked' : ''} />
                  <span>Featured — home page rail</span>
                </label>
              </div>
            </div>

            <div class="inspector-card">
              <h3 class="inspector-title">Pricing</h3>
              <div class="check-row-group">
                <label class="check-row">
                  <input type="checkbox" name="is_paid" id="f-is-paid" ${article?.is_paid ? 'checked' : ''} />
                  <span>Paid article — only buyers can read it</span>
                </label>
              </div>
              <div class="field" id="price-field" ${article?.is_paid ? '' : 'hidden'}>
                <label for="f-price">Price (INR)<span class="field-required" aria-hidden="true">*</span></label>
                <input class="input" id="f-price" name="price" type="number" min="1" step="0.01" required
                  value="${escapeHtml(article?.price ?? '')}" placeholder="149" />
                <span class="field-hint">Charged once. Buyers can also download the article as a PDF.</span>
              </div>
            </div>

            <div class="inspector-card">
              <h3 class="inspector-title">Taxonomy</h3>
              <div class="field">
                <label for="f-category">Category</label>
                <select class="select" id="f-category" name="category">${categoryOptions}</select>
              </div>

              <div class="field">
                <label for="f-tags">Tags</label>
                <select class="select" id="f-tags" name="tags" multiple size="4">${tagOptions}</select>
                <span class="field-hint">Hold Ctrl/Cmd to select several.</span>
                <div class="tags-chips-preview" id="tags-chips-preview"></div>
              </div>
            </div>

            ${article ? `
            <div class="inspector-card">
              <div class="inspector-header-row">
                <h3 class="inspector-title">Summary &amp; Excerpt</h3>
                <button class="button button-secondary button-sm" type="button" id="btn-auto-excerpt" title="Generate excerpt from article text">Generate</button>
              </div>
              <div class="field">
                <textarea class="textarea" id="f-excerpt" name="excerpt" rows="3" placeholder="One or two sentences shown on cards and search results.">${escapeHtml(excerpt)}</textarea>
                <span class="char-count" id="excerpt-char-count">0 characters</span>
              </div>
            </div>

            <div class="inspector-card">
              <h3 class="inspector-title">Reader quiz</h3>
              <p class="field-hint">
                Review the question bank, edit AI drafts and activate the questions readers
                should see. Inactive questions stay here but are not served.
              </p>
              <button class="button button-secondary button-sm" type="button" id="review-quiz-btn">
                Review quiz
              </button>
            </div>
            ` : ''}

            <div class="inspector-card">
              <h3 class="inspector-title">Media &amp; Embeds</h3>
              <div class="field">
                <label for="f-featured-image">Featured Image</label>
                <div class="img-drop-zone" id="img-drop-zone">
                  <div class="img-drop-zone__idle" id="img-drop-idle">
                    <svg class="img-drop-zone__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                    <span>Drop image or <button type="button" class="img-drop-zone__browse" id="img-browse-btn">browse</button></span>
                    <span class="img-drop-zone__hint">or paste a URL below</span>
                  </div>
                  <div class="img-drop-zone__uploading" id="img-drop-uploading" hidden>
                    <span class="loading-spinner"></span> Uploading…
                  </div>
                </div>
                <input type="file" id="img-file-input" accept="image/*" hidden />
                <input class="input" id="f-featured-image" name="featured_image" type="url" value="${escapeHtml(article?.featured_image || '')}" placeholder="https://… or drop an image above" />
                <div class="img-preview-card" id="img-preview-card" ${article?.featured_image ? '' : 'hidden'}>
                  <img class="img-preview-thumb" id="img-preview-thumb" src="${escapeHtml(article?.featured_image || '')}" alt="Cover preview" />
                  <button type="button" class="img-preview-remove" id="img-remove-btn" title="Remove featured image">✕</button>
                </div>
              </div>

              <div class="field">
                <label for="f-video-url">Video URL</label>
                <input class="input" id="f-video-url" name="video_url" type="url" value="${escapeHtml(article?.video_url || '')}" placeholder="https://www.youtube.com/watch?v=…" />
                <span class="video-badge" id="video-badge" ${article?.video_url ? '' : 'hidden'}>Video attached</span>
              </div>
            </div>
          </aside>
        </div>
      </form>
    </div>`;
}

/**
 * Builds the Editor.js instance from the registry.
 *
 * The block toolbar mirrors `SUPPORTED_BLOCK_TYPES` in
 * backend/apps/articles/models.py — see `editor-tools/registry.js`, which holds
 * the mapping and is verified against the backend allow-list by
 * `.check-editor-tools.mjs`. Bold, italic and inline links are internal to
 * Editor.js 2.30 and need no entry.
 *
 * Availability is measured rather than assumed: a tool that failed to load is
 * simply absent from `tools`, and `toolStatus.missing` records it so the form
 * can block the save instead of quietly losing the block.
 */
function imageToolConfig() {
  return {
    field: 'file',
    inlineToolbar: true,
    uploader: {
      async uploadByFile(file) {
        try {
          const url = await uploadImage(file);
          return { success: 1, file: { url, name: file.name } };
        } catch (error) {
          // Editor.js renders `message` inside the block instead of throwing,
          // so an oversize file or a dropped upload is reported where the
          // editor is looking rather than as an unhandled rejection.
          return { success: 0, message: friendlyError(error) };
        }
      },
    },
  };
}

function pdfToolConfig() {
  return {
    upload: async (file) => {
      try {
        return await uploadPdf(file);
      } catch (error) {
        // The block renders `error.message` in place; friendlyError gives the
        // same sentence every other panel surface uses.
        throw new Error(friendlyError(error));
      }
    },
  };
}

function buildEditor(initialData) {
  toolStatus = resolveEditorTools({
    imageToolConfig: imageToolConfig(),
    pdfToolConfig: pdfToolConfig(),
  });

  if (toolStatus.missing.length) {
    console.warn(
      'Editor.js tools unavailable:',
      toolStatus.missing.map((tool) => `${tool.blockType} (${tool.source}${tool.globalName ? `:${tool.globalName}` : ''})`),
    );
  }

  // Editor.js emits `onChange` while it renders the initial document. Treating
  // that as an edit marked a freshly opened article dirty, so leaving it — even
  // to "New article" — raised a discard prompt for work that did not exist.
  let ready = false;

  return new window.EditorJS({
    holder: 'editorjs',
    data: initialData,
    placeholder: 'Write the lesson…',
    tools: toolStatus.tools,
    onReady: () => {
      ready = true;
    },
    // Typing in the body has to count as unsaved work just like editing a field.
    onChange: () => {
      if (ready) formIsDirty = true;
    },
  });
}

/** Appends a PDF attachment block after the block the author is editing. */
async function insertPdfAttachment() {
  if (!editor) return;
  try {
    await editor.isReady;
  } catch {
    return;
  }
  if (!editor.blocks || typeof editor.blocks.insert !== 'function') return;
  const count = typeof editor.blocks.getBlocksCount === 'function' ? editor.blocks.getBlocksCount() : 0;
  const current = typeof editor.blocks.getCurrentBlockIndex === 'function'
    ? editor.blocks.getCurrentBlockIndex()
    : -1;
  const index = Number.isInteger(current) && current >= 0 && current < count ? current + 1 : count;

  editor.blocks.insert('pdf', {}, {}, index, false);
  formIsDirty = true;
  const textEl = document.querySelector('#save-status-text');
  const dotEl = document.querySelector('.save-status-dot');
  if (textEl) textEl.textContent = 'Unsaved changes';
  if (dotEl) dotEl.classList.add('is-dirty');

  requestAnimationFrame(() => {
    const blocks = document.querySelectorAll('#editorjs .cdx-pdf');
    const last = blocks[blocks.length - 1];
    if (last && typeof last.scrollIntoView === 'function') {
      last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
}

/** Block-type names the panel should warn about, derived from the registry. */
function missingToolLabels() {
  return toolStatus.missing.map((tool) => `${tool.label.toLowerCase()} (${tool.globalName || tool.source})`);
}

/**
 * Blocks the save button and explains why, when the loaded article contains a
 * block type the editor cannot represent.
 *
 * @returns {string[]} the offending block types, empty when saving is safe.
 */
function blockedBlockTypes(article) {
  try {
    assertDocumentIsEditable(article?.content, toolStatus.available);
    return [];
  } catch (error) {
    if (error instanceof UnsupportedBlocksError) return error.blockTypes;
    throw error;
  }
}

/** Explains a refused save without touching the article. */
function reportBlockedSave(blockTypes) {
  statusMessage(
    'Cannot save this article safely. The editor has no tool for the block type'
      + `${blockTypes.length > 1 ? 's' : ''} below, and saving would delete the existing content. `
      + 'Reload the page; if this persists the tool failed to load.',
    'error',
    blockTypes,
  );
}

async function renderArticleForm(id) {
  const route = currentRoute;
  destroyEditor();
  // A freshly loaded article matches what is on the server, so there is nothing
  // to warn about until the author changes something. Resetting here (rather
  // than only marking clean after a save) means a failed save keeps the guard
  // armed, which is the case where losing work would hurt most.
  markClean();
  app.innerHTML = loadingMarkup(id ? 'Loading article…' : 'Preparing editor…');
  if (pendingStatus) {
    statusMessage(pendingStatus.text, pendingStatus.kind);
    pendingStatus = null;
  } else {
    statusMessage('');
  }

  try {
    await loadTaxonomy();
    const article = id ? await getArticle(id) : null;
    if (!routeIsCurrent(route)) return;

    app.innerHTML = articleFormMarkup(article);

    if (!editorToolsAvailable()) {
      statusMessage(
        'The Editor.js library could not be loaded (blocked network or ad-blocker). Article text cannot be edited right now.',
        'error'
      );
      document.querySelector('#save-btn').disabled = true;
      document.querySelector('#preview-btn').disabled = true;
      return;
    }

    editor = buildEditor(article?.content || { time: Date.now(), blocks: [], version: EDITOR_VERSION });

    const addPdfBtn = document.querySelector('#add-pdf-btn');
    if (addPdfBtn) {
      if (toolStatus.available.has('pdf')) {
        addPdfBtn.addEventListener('click', () => insertPdfAttachment());
      } else {
        addPdfBtn.hidden = true;
      }
    }

    // Fail before the editor is even usable: a stub block cannot be edited, and
    // this is the only place that can say so unambiguously.
    const blocked = blockedBlockTypes(article);
    if (blocked.length) {
      document.querySelector('#save-btn').disabled = true;
      document.querySelector('#preview-btn').disabled = true;
      reportBlockedSave(blocked);
      return;
    }

    if (toolStatus.missing.length) {
      // Non-fatal: the remaining blocks still work, so say exactly what is gone.
      statusMessage(
        `Editor tools unavailable: ${missingToolLabels().join(', ')}. `
          + 'Blocks of those types cannot be added until the tool loads.',
        'info'
      );
    }

    const form = document.querySelector('#article-form');
    form.addEventListener('submit', (event) => saveArticle(event, article));
    watchFormForChanges(form);
    document.querySelector('#preview-btn').addEventListener('click', openPreview);

    const reindexBtn = document.querySelector('#reindex-btn');
    if (reindexBtn) reindexBtn.addEventListener('click', () => reindex(article));

    const reviewQuizBtn = document.querySelector('#review-quiz-btn');
    if (reviewQuizBtn) reviewQuizBtn.addEventListener('click', () => openQuizReview(article));

    setupArticleFormInteractions(form, article);
    // The editor and the form's own setup can emit input/change events while
    // they populate. A freshly opened form is not an unsaved draft, so the
    // guard must start clean — otherwise "New article" prompts to discard a
    // document the author never touched.
    markClean();
  } catch (error) {
    if (!routeIsCurrent(route)) return;
    app.innerHTML = failureMarkup(friendlyError(error));
  }
}

function setupArticleFormInteractions(form, article) {
  const draftKey = `csehub_draft_${article?.id || 'new'}`;
  let autosaveTimer = null;
  let metricsTimer = null;

  function updateSaveIndicator(dirty) {
    const textEl = document.querySelector('#save-status-text');
    const dotEl = document.querySelector('.save-status-dot');
    if (textEl) textEl.textContent = dirty ? 'Unsaved changes' : 'Draft ready';
    if (dotEl) dotEl.classList.toggle('is-dirty', dirty);
  }

  async function updateMetrics() {
    clearTimeout(metricsTimer);
    metricsTimer = setTimeout(async () => {
      const titleWords = (form.title?.value || '').trim().split(/\s+/).filter(Boolean).length;
      let bodyWords = 0;
      if (editor && typeof editor.save === 'function') {
        try {
          const content = await editor.save();
          const plain = contentToPlainText(content, Number.MAX_SAFE_INTEGER);
          bodyWords = plain.trim().split(/\s+/).filter(Boolean).length;
        } catch {
          /* editor not ready */
        }
      }
      const totalWords = titleWords + bodyWords;
      const readMin = Math.max(1, Math.round(totalWords / 200));
      const wcEl = document.querySelector('#metric-word-count');
      const rtEl = document.querySelector('#metric-read-time');
      if (wcEl) wcEl.textContent = `${totalWords.toLocaleString('en-US')} words`;
      if (rtEl) rtEl.textContent = `${readMin} min read`;
    }, 300);
  }

  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(async () => {
      if (!editor || !isDirty()) return;
      try {
        const content = await editor.save();
        const draft = {
          title: form.title?.value || '',
          slug: form.slug?.value || '',
          excerpt: form.excerpt?.value || '',
          featured_image: form.featured_image?.value || '',
          video_url: form.video_url?.value || '',
          category: form.category?.value || '',
          tags: [...(form.tags?.selectedOptions || [])].map((o) => o.value),
          is_published: Boolean(form.is_published?.checked),
          is_featured: Boolean(form.is_featured?.checked),
          is_paid: Boolean(form.is_paid?.checked),
          price: form.price?.value || '',
          content,
          savedAt: Date.now(),
        };
        localStorage.setItem(draftKey, JSON.stringify(draft));
        const textEl = document.querySelector('#save-status-text');
        const dotEl = document.querySelector('.save-status-dot');
        if (textEl) textEl.textContent = 'Draft saved locally';
        if (dotEl) dotEl.classList.remove('is-dirty');
      } catch {
        /* storage may be restricted */
      }
    }, 1500);
  }

  // Pricing: the price input is only meaningful while the article is paid, so
  // ticking the box reveals the one field the save path will then require.
  function updatePriceVisibility() {
    const priceField = document.querySelector('#price-field');
    if (priceField) priceField.hidden = !form.is_paid?.checked;
  }
  form.is_paid?.addEventListener('change', () => {
    formIsDirty = true;
    updateSaveIndicator(true);
    updatePriceVisibility();
    scheduleAutosave();
  });
  updatePriceVisibility();

  // Update handlers
  form.addEventListener('input', () => {
    updateSaveIndicator(true);
    updateMetrics();
    scheduleAutosave();
  });

  // Auto-slug
  document.querySelector('#btn-auto-slug')?.addEventListener('click', () => {
    const titleVal = form.title?.value || '';
    if (titleVal && form.slug) {
      form.slug.value = slugify(titleVal);
      formIsDirty = true;
      updateSaveIndicator(true);
      scheduleAutosave();
      scheduleSlugCheck();
    }
  });

  // Live slug preview. Shows the URL a save would store, then asks the server
  // whether the typed slug is free — the server owns the rule that a collision
  // becomes `-2`, so this line can only ever repeat that answer, never invent
  // one. A failed probe therefore falls back to the derived URL silently: this
  // is a convenience, and a broken preview must not look like a broken save.
  const slugPreview = document.querySelector('#slug-preview');
  const slugPreviewUrl = document.querySelector('#slug-preview-url');
  const slugPreviewStatus = document.querySelector('#slug-preview-status');
  let slugCheckTimer = null;
  let slugCheckToken = 0;

  function slugCandidate() {
    const typed = (form.slug?.value || '').trim();
    if (typed) return typed;
    return slugify((form.title?.value || '').trim());
  }

  function renderSlugPreview({ candidate, slug, available, takenBy } = {}) {
    if (!slugPreview) return;
    if (!candidate) {
      slugPreview.hidden = true;
      return;
    }
    slugPreview.hidden = false;
    if (slugPreviewUrl) {
      slugPreviewUrl.textContent = `/article.html?slug=${slug || candidate}`;
    }
    if (!slugPreviewStatus) return;
    if (available === undefined) {
      slugPreviewStatus.dataset.state = 'pending';
      slugPreviewStatus.textContent = 'Checking…';
    } else if (available) {
      slugPreviewStatus.dataset.state = 'ok';
      slugPreviewStatus.textContent = 'Available';
    } else {
      slugPreviewStatus.dataset.state = 'conflict';
      slugPreviewStatus.textContent = takenBy
        ? `Taken by “${takenBy.title}”${takenBy.is_published ? '' : ' (draft)'} — saving will use ${slug}`
        : `Will save as ${slug}`;
    }
  }

  async function checkSlug() {
    const candidate = slugCandidate();
    if (!candidate) {
      renderSlugPreview();
      return;
    }
    const token = ++slugCheckToken;
    const params = new URLSearchParams({ slug: candidate });
    if (article?.id) params.set('exclude', String(article.id));
    try {
      const result = await apiFetch(`/articles/slug-check/?${params.toString()}`);
      // A newer keystroke owns the line: an older answer must not overwrite it.
      if (token !== slugCheckToken) return;
      renderSlugPreview({
        candidate: result.candidate,
        slug: result.slug,
        available: result.available,
        takenBy: result.taken_by,
      });
    } catch (error) {
      if (token !== slugCheckToken) return;
      console.warn('Slug preview unavailable', error);
      renderSlugPreview({ candidate });
    }
  }

  function scheduleSlugCheck() {
    // Paint the unverified URL at once so the line never lags behind typing.
    renderSlugPreview({ candidate: slugCandidate() });
    clearTimeout(slugCheckTimer);
    slugCheckTimer = setTimeout(checkSlug, 350);
  }

  form.title?.addEventListener('input', scheduleSlugCheck);
  form.slug?.addEventListener('input', scheduleSlugCheck);
  scheduleSlugCheck();

  // Auto-excerpt
  document.querySelector('#btn-auto-excerpt')?.addEventListener('click', async () => {
    if (editor && typeof editor.save === 'function') {
      try {
        const content = await editor.save();
        const plain = contentToPlainText(content, 180);
        if (plain && form.excerpt) {
          form.excerpt.value = plain;
          updateExcerptCounter();
          formIsDirty = true;
          updateSaveIndicator(true);
          scheduleAutosave();
        }
      } catch {
        /* ignore */
      }
    }
  });

  function updateExcerptCounter() {
    const counter = document.querySelector('#excerpt-char-count');
    if (counter && form.excerpt) {
      counter.textContent = `${form.excerpt.value.length} characters`;
    }
  }
  form.excerpt?.addEventListener('input', updateExcerptCounter);
  updateExcerptCounter();

  function updateImagePreview() {
    const card = document.querySelector('#img-preview-card');
    const thumb = document.querySelector('#img-preview-thumb');
    const dropZone = document.querySelector('#img-drop-zone');
    const url = safeUrl(form.featured_image?.value?.trim());
    if (card && thumb) {
      if (url) {
        thumb.src = url;
        card.hidden = false;
        if (dropZone) dropZone.hidden = true;
      } else {
        card.hidden = true;
        if (dropZone) dropZone.hidden = false;
      }
    }
  }
  form.featured_image?.addEventListener('input', updateImagePreview);
  updateImagePreview();

  // Featured image: drag-and-drop + browse upload
  async function handleFeaturedImageUpload(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const idle = document.querySelector('#img-drop-idle');
    const uploading = document.querySelector('#img-drop-uploading');
    if (idle) idle.hidden = true;
    if (uploading) uploading.hidden = false;

    try {
      const url = await uploadImage(file);
      if (form.featured_image) {
        form.featured_image.value = url;
        formIsDirty = true;
        updateImagePreview();
      }
    } catch (err) {
      statusMessage(`Image upload failed: ${friendlyError(err)}`, 'error');
    } finally {
      if (idle) idle.hidden = false;
      if (uploading) uploading.hidden = true;
    }
  }

  const dropZone = document.querySelector('#img-drop-zone');
  if (dropZone) {
    ['dragenter', 'dragover'].forEach((evt) => {
      dropZone.addEventListener(evt, (e) => { e.preventDefault(); dropZone.classList.add('is-drag-over'); });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dropZone.addEventListener(evt, () => { dropZone.classList.remove('is-drag-over'); });
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFeaturedImageUpload(file);
    });
  }

  document.querySelector('#img-browse-btn')?.addEventListener('click', () => {
    document.querySelector('#img-file-input')?.click();
  });
  document.querySelector('#img-file-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleFeaturedImageUpload(file);
    e.target.value = '';
  });

  document.querySelector('#img-remove-btn')?.addEventListener('click', () => {
    if (form.featured_image) {
      form.featured_image.value = '';
      formIsDirty = true;
      updateImagePreview();
    }
  });

  function updateVideoBadge() {
    const badge = document.querySelector('#video-badge');
    const url = form.video_url?.value?.trim();
    if (badge) badge.hidden = !url;
  }
  form.video_url?.addEventListener('input', updateVideoBadge);
  updateVideoBadge();

  function updateTagsPreview() {
    const preview = document.querySelector('#tags-chips-preview');
    if (!preview || !form.tags) return;
    const selected = [...form.tags.selectedOptions].map((opt) => opt.textContent);
    preview.innerHTML = selected.map((tag) => `<span class="tag-chip">${escapeHtml(tag)}</span>`).join('');
  }
  form.tags?.addEventListener('change', updateTagsPreview);
  updateTagsPreview();

  // Mobile sidebar toggle
  document.querySelector('#toggle-sidebar-btn')?.addEventListener('click', () => {
    const sidebar = document.querySelector('.admin-editor-sidebar');
    if (sidebar) sidebar.classList.toggle('is-collapsed');
  });

  // Local draft check
  try {
    const raw = localStorage.getItem(draftKey);
    if (raw) {
      const draft = JSON.parse(raw);
      const serverTime = article?.updated_at ? new Date(article.updated_at).getTime() : 0;
      if (draft.savedAt && draft.savedAt > serverTime + 5000) {
        const banner = document.querySelector('#draft-banner');
        const timeEl = document.querySelector('#draft-saved-at');
        if (banner && timeEl) {
          timeEl.textContent = new Date(draft.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          banner.hidden = false;

          document.querySelector('#btn-restore-draft')?.addEventListener('click', () => {
            if (draft.title) form.title.value = draft.title;
            if (draft.slug && form.slug) form.slug.value = draft.slug;
            if (draft.excerpt && form.excerpt) form.excerpt.value = draft.excerpt;
            if (draft.featured_image) form.featured_image.value = draft.featured_image;
            if (draft.video_url) form.video_url.value = draft.video_url;
            if (draft.category) form.category.value = draft.category;
            if (draft.is_published !== undefined) form.is_published.checked = draft.is_published;
            if (draft.is_featured !== undefined) form.is_featured.checked = draft.is_featured;
            if (draft.is_paid !== undefined && form.is_paid) form.is_paid.checked = draft.is_paid;
            if (draft.price !== undefined && form.price) form.price.value = draft.price;
            if (draft.tags && form.tags) {
              const set = new Set(draft.tags.map(String));
              [...form.tags.options].forEach((o) => { o.selected = set.has(String(o.value)); });
            }
            if (draft.content && editor && typeof editor.render === 'function') {
              editor.render(draft.content);
            }
            banner.hidden = true;
            updateMetrics();
            updateImagePreview();
            updateVideoBadge();
            updateTagsPreview();
            updateExcerptCounter();
            updatePriceVisibility();
            statusMessage('Local draft restored.', 'info');
          });

          document.querySelector('#btn-discard-draft')?.addEventListener('click', () => {
            localStorage.removeItem(draftKey);
            banner.hidden = true;
          });
        }
      }
    }
  } catch {
    /* storage unavailable */
  }

  updateMetrics();
}


/**
 * Whether the editor holds anything worth saving.
 *
 * Text is measured with `contentToPlainText` so that this and the excerpt
 * builder cannot drift apart over what "content" means. That helper flattens a
 * document to its text, though, and an image or PDF attachment carries none —
 * so either file block on its own is counted here instead of reading as an
 * empty body. Its URL sits under `file.url` (see `renderImageBlock` and
 * `renderPdfBlock`), which is the other reason a check for `data.url` alone
 * would not have found it.
 */
function documentHasBody(content) {
  if (contentToPlainText(content, Number.MAX_SAFE_INTEGER)) return true;
  return (content?.blocks || []).some(
    (block) => (block?.type === 'image' || block?.type === 'pdf')
      && Boolean(block.data?.file?.url || block.data?.url)
  );
}

async function collectPayload() {
  const form = document.querySelector('#article-form');
  if (!editor) throw new Error('The editor is not ready.');

  // `save` is attached by Editor.js's own `exportAPI` when its bootstrap
  // resolves, so a save pressed inside that window used to fail with
  // "editor.save is not a function" — an error that says nothing about what to
  // do, on a button the author has no reason to think is early.
  await editor.isReady;

  const content = await editor.save();

  // Keep the excerpt useful without making the author write it twice. A new
  // article has no excerpt field at all, so this is where it is actually built;
  // on an edit the field is pre-filled and a blank one regenerates.
  const excerpt = form.excerpt?.value.trim() || contentToPlainText(content, 180);

  return {
    title: form.title.value.trim(),
    // Blank on a new article: the server derives the slug from the title and
    // resolves collisions, so the client must not invent one.
    slug: form.slug?.value.trim() || '',
    excerpt,
    featured_image: safeUrl(form.featured_image.value.trim()),
    video_url: safeUrl(form.video_url.value.trim()),
    category: form.category.value ? Number(form.category.value) : null,
    tags: [...form.tags.selectedOptions].map((option) => Number(option.value)),
    content,
    is_published: form.is_published.checked,
    is_featured: form.is_featured.checked,
    is_paid: Boolean(form.is_paid?.checked),
    // Kept even while the article is free, so unticking the box does not erase
    // the price the author set earlier. The server only enforces it when paid.
    price: Number(form.price?.value || 0),
  };
}

async function saveArticle(event, article) {
  event.preventDefault();
  const saveBtn = document.querySelector('#save-btn');
  statusMessage('');

  // Checked against the *stored* document before anything is read out of the
  // editor: Editor.js omits blocks whose tool is unregistered, so asking it to
  // save first would hand us a document with the unsupported blocks already
  // gone. Bailing out here means no request is sent and the article is untouched.
  const blocked = blockedBlockTypes(article);
  if (blocked.length) {
    reportBlockedSave(blocked);
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';

  // The form is `novalidate` and a route change can replace the button mid-flight,
  // so both restore paths go through here rather than repeating the lines.
  const restoreSaveButton = () => {
    if (!document.body.contains(saveBtn)) return;
    saveBtn.disabled = false;
    saveBtn.textContent = article ? 'Save changes' : 'Create article';
  };

  try {
    const payload = await collectPayload();

    // The two fields marked with a `*` are enforced here, not by a `required`
    // attribute: the form is `novalidate`, so the browser would never speak.
    const missing = [];
    if (!payload.title) missing.push('a title');
    if (!documentHasBody(payload.content)) missing.push('a body');

    if (missing.length) {
      statusMessage(`An article needs ${missing.join(' and ')} before it can be saved.`, 'error');
      restoreSaveButton();
      return;
    }

    // The server refuses this too, but catching it here keeps the author from
    // spending a round-trip to be told about a field sitting in the sidebar.
    if (payload.is_paid && !(payload.price >= 1)) {
      statusMessage('Set a price of at least 1, or untick "Paid article".', 'error');
      restoreSaveButton();
      return;
    }

    const saved = article
      ? await updateArticle(article.id, payload)
      : await createArticle(payload);

    try {
      localStorage.removeItem(`csehub_draft_${article?.id || 'new'}`);
    } catch {
      /* ignore */
    }

    pendingStatus = {
      text: payload.is_published
        ? 'Saved and published. Update the AI index so the assistant can read it.'
        : 'Saved as a draft.',
      kind: 'success',
    };

    // Route to the saved article so a refresh does not create a duplicate.
    // `navigate` triggers `renderRoute` (directly if already on this hash, or
    // via `hashchange` when moving from #/articles/new).
    navigate(`#/articles/${saved.id}/edit`);
  } catch (error) {
    statusMessage(`Unable to save: ${friendlyError(error)}`, 'error');
    restoreSaveButton();
  }
}

async function reindex(article) {
  const btn = document.querySelector('#reindex-btn');
  if (!btn || btn.disabled) return;

  const restore = () => {
    if (!document.body.contains(btn)) return;
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    btn.textContent = 'Update AI index';
  };

  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.innerHTML = '<span class="button-spinner" aria-hidden="true"></span> Indexing…';
  statusMessage('Sending this article to the vector store…');

  try {
    const result = await withTimeout(
      reindexArticle(article.id),
      120_000,
      'Indexing did not finish in time. It may still complete in the background — refresh in a moment to check.',
    );
    statusMessage(`AI index updated — ${result.chunks} chunks embedded.`, 'success');
  } catch (error) {
    // Restore first: the error dialog is modal, and the button must not sit
    // disabled behind it while the author reads the message.
    restore();
    await notify('AI indexing failed', friendlyError(error), 'error');
    return;
  }

  restore();
}

/* ------------------------------------------------------------ quiz review */

const QUIZ_OPTION_FIELDS = ['option_a', 'option_b', 'option_c', 'option_d'];
const QUIZ_OPTION_LETTERS = ['A', 'B', 'C', 'D'];
// Mirrors `QuizQuestion.DIFFICULTY_CHOICES`; the reader sees the label, the API
// stores the value.
const QUIZ_DIFFICULTIES = [
  ['beginner', 'Beginner'],
  ['intermediate', 'Intermediate'],
  ['advanced', 'Advanced'],
];

function setQuizReviewStatus(modal, text, kind = 'info') {
  const el = modal.querySelector('#quiz-review-status');
  if (!el) return;
  el.hidden = !text;
  el.className = text ? `alert alert-${kind}` : '';
  el.textContent = text;
}

function updateQuizReviewSummary(modal, state) {
  const summary = modal.querySelector('#quiz-review-summary');
  if (!summary) return;
  const total = state.questions.length;
  const active = state.questions.filter((question) => question.is_active).length;
  summary.textContent = total
    ? `${total} question${total === 1 ? '' : 's'} in the bank · ${active} active`
    : 'No questions yet.';
}

function quizReviewEmptyMarkup() {
  return `
    <div class="quiz-review-empty">
      <p>
        No questions in this article's bank yet. Generate a set with AI, then review,
        edit and activate the ones you want readers to see.
      </p>
      <button class="button button-primary button-sm" type="button" data-quiz-generate>
        Generate with AI
      </button>
    </div>`;
}

function quizQuestionCardMarkup(question, index) {
  const correct = Number(question.correct_option);
  const options = QUIZ_OPTION_FIELDS.map((field, optionIndex) => {
    const optionId = `quiz-correct-${question.id}-${optionIndex}`;
    return `
      <div class="quiz-review-option">
        <input
          id="${optionId}"
          type="radio"
          name="quiz-correct-${question.id}"
          value="${optionIndex}"
          ${correct === optionIndex ? 'checked' : ''}
          data-field="correct_option"
        />
        <label class="quiz-review-option-letter" for="${optionId}">
          ${QUIZ_OPTION_LETTERS[optionIndex]}
        </label>
        <input
          class="input"
          data-field="${field}"
          value="${escapeHtml(question[field] || '')}"
          aria-label="Option ${QUIZ_OPTION_LETTERS[optionIndex]} text"
        />
      </div>`;
  }).join('');

  return `
    <article class="quiz-review-card" data-quiz-card data-question-id="${question.id}">
      <header class="quiz-review-card-head">
        <span class="quiz-review-index" data-quiz-index>Q${index + 1}</span>
        <span class="badge">${question.source === 'ai' ? 'AI-generated' : 'Manual'}</span>
        <span class="badge ${question.is_active ? 'badge-published' : 'badge-draft'}" data-quiz-status>
          ${question.is_active ? 'Active' : 'Inactive'}
        </span>
        <button class="button button-danger button-sm" type="button" data-quiz-delete>
          Delete
        </button>
      </header>

      <label class="field">
        <span class="field-label">Question</span>
        <textarea class="textarea" data-field="prompt" rows="2">${escapeHtml(question.prompt)}</textarea>
      </label>

      <label class="field quiz-review-difficulty">
        <span class="field-label">Difficulty</span>
        <select class="select" data-field="difficulty">
          ${QUIZ_DIFFICULTIES.map(([value, label]) => `
            <option value="${value}" ${question.difficulty === value ? 'selected' : ''}>${label}</option>
          `).join('')}
        </select>
      </label>

      <fieldset class="quiz-review-options">
        <legend>Options <span class="field-hint">Choose the correct one.</span></legend>
        ${options}
      </fieldset>

      <label class="field">
        <span class="field-label">Explanation</span>
        <textarea class="textarea" data-field="explanation" rows="2">${escapeHtml(question.explanation || '')}</textarea>
      </label>

      <div class="quiz-review-card-actions">
        <button class="button button-primary button-sm" type="button" data-quiz-save>
          Save changes
        </button>
        <button class="button button-secondary button-sm" type="button" data-quiz-toggle>
          ${question.is_active ? 'Deactivate' : 'Activate'}
        </button>
      </div>
    </article>`;
}

function renderQuizReviewList(modal, state) {
  const list = modal.querySelector('#quiz-review-list');
  if (!list) return;
  list.innerHTML = state.questions.length
    ? state.questions.map(quizQuestionCardMarkup).join('')
    : quizReviewEmptyMarkup();
  updateQuizReviewSummary(modal, state);
}

function appendQuizReviewCards(modal, state, questions) {
  const list = modal.querySelector('#quiz-review-list');
  if (!list || !questions.length) return;
  list.querySelector('.quiz-review-empty')?.remove();
  const start = state.questions.length - questions.length;
  list.insertAdjacentHTML(
    'beforeend',
    questions.map((question, index) => quizQuestionCardMarkup(question, start + index)).join('')
  );
}

async function loadQuizReview(modal, state) {
  const list = modal.querySelector('#quiz-review-list');
  const summary = modal.querySelector('#quiz-review-summary');
  state.loading = true;
  setQuizReviewStatus(modal, '');
  if (summary) summary.textContent = 'Loading questions…';
  if (list) list.innerHTML = loadingMarkup('Loading questions…');

  try {
    const payload = await getQuizReview(state.articleId);
    if (!document.body.contains(modal)) return;
    state.questions = Array.isArray(payload?.questions) ? payload.questions : [];
    renderQuizReviewList(modal, state);
  } catch (error) {
    if (!document.body.contains(modal)) return;
    state.questions = [];
    if (summary) summary.textContent = 'Unable to load the question bank.';
    if (list) {
      list.innerHTML = `
        <div class="quiz-review-empty">
          <p>Unable to load the question bank: ${escapeHtml(friendlyError(error))}</p>
          <button class="button button-secondary button-sm" type="button" data-quiz-retry>
            Try again
          </button>
        </div>`;
    }
  } finally {
    state.loading = false;
  }
}

function collectQuizQuestionPayload(card) {
  const value = (field) => card.querySelector(`[data-field="${field}"]`)?.value.trim() || '';
  const options = QUIZ_OPTION_FIELDS.map(value);
  const prompt = value('prompt');
  const explanation = value('explanation');
  const selected = card.querySelector('input[data-field="correct_option"]:checked');

  if (!prompt) throw new Error('Enter the question text before saving.');
  if (options.some((option) => !option)) throw new Error('All four options are required.');
  if (new Set(options.map((option) => option.toLowerCase())).size !== 4) {
    throw new Error('The four options must be distinct.');
  }
  if (!selected) throw new Error('Mark which option is the correct one.');

  return {
    prompt,
    option_a: options[0],
    option_b: options[1],
    option_c: options[2],
    option_d: options[3],
    correct_option: Number(selected.value),
    explanation,
    difficulty: value('difficulty') || 'intermediate',
  };
}

function setQuizCardActiveState(card, question) {
  const status = card.querySelector('[data-quiz-status]');
  if (status) {
    status.textContent = question.is_active ? 'Active' : 'Inactive';
    status.className = `badge ${question.is_active ? 'badge-published' : 'badge-draft'}`;
  }
  const toggle = card.querySelector('[data-quiz-toggle]');
  if (toggle) toggle.textContent = question.is_active ? 'Deactivate' : 'Activate';
}

async function saveQuizQuestion(modal, state, card) {
  const questionId = Number(card.dataset.questionId);
  let payload;
  try {
    payload = collectQuizQuestionPayload(card);
  } catch (error) {
    setQuizReviewStatus(modal, error.message, 'error');
    return;
  }

  const btn = card.querySelector('[data-quiz-save]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Saving…';
  }
  setQuizReviewStatus(modal, 'Saving question…');

  try {
    const updated = await updateQuizQuestion(state.articleId, questionId, payload);
    const index = state.questions.findIndex((question) => question.id === questionId);
    if (index !== -1) state.questions[index] = { ...state.questions[index], ...updated };
    setQuizCardActiveState(card, updated);
    updateQuizReviewSummary(modal, state);
    setQuizReviewStatus(
      modal,
      updated.is_active
        ? 'Question saved.'
        : 'Question saved. Activate it when it is ready for readers.',
      'success'
    );
  } catch (error) {
    setQuizReviewStatus(modal, `Unable to save the question: ${friendlyError(error)}`, 'error');
  } finally {
    if (document.body.contains(btn)) {
      btn.disabled = false;
      btn.textContent = 'Save changes';
    }
  }
}

async function toggleQuizQuestion(modal, state, card) {
  const questionId = Number(card.dataset.questionId);
  const current = state.questions.find((question) => question.id === questionId);
  if (!current) return;

  const nextActive = !current.is_active;
  // Activating is a commitment, so it also saves any edits on the card. Without
  // this an editor could fix a typo, press Activate, and publish the old text.
  let payload = { is_active: nextActive };
  if (nextActive) {
    try {
      payload = { ...collectQuizQuestionPayload(card), is_active: true };
    } catch (error) {
      setQuizReviewStatus(modal, error.message, 'error');
      return;
    }
  }

  const btn = card.querySelector('[data-quiz-toggle]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = nextActive ? 'Activating…' : 'Deactivating…';
  }
  setQuizReviewStatus(
    modal,
    nextActive ? 'Activating question…' : 'Deactivating question…'
  );

  try {
    const updated = await updateQuizQuestion(state.articleId, questionId, payload);
    const index = state.questions.findIndex((question) => question.id === questionId);
    if (index !== -1) state.questions[index] = { ...current, ...updated };
    setQuizCardActiveState(card, updated);
    updateQuizReviewSummary(modal, state);
    setQuizReviewStatus(
      modal,
      updated.is_active
        ? 'Question activated. Readers can now be served it.'
        : 'Question deactivated. It stays in the bank but is not served.',
      'success'
    );
  } catch (error) {
    setQuizReviewStatus(
      modal,
      `Unable to ${nextActive ? 'activate' : 'deactivate'} the question: ${friendlyError(error)}`,
      'error'
    );
  } finally {
    if (document.body.contains(btn)) {
      const latest = state.questions.find((question) => question.id === questionId) || current;
      btn.disabled = false;
      btn.textContent = latest.is_active ? 'Deactivate' : 'Activate';
    }
  }
}

async function deleteQuizQuestionFromReview(modal, state, card) {
  const questionId = Number(card.dataset.questionId);
  const question = state.questions.find((row) => row.id === questionId);
  if (!question) return;

  const { confirmed } = await confirmAction({
    title: 'Delete this question?',
    message: "This removes it from the article's question bank. This cannot be undone.",
    confirmLabel: 'Delete question',
    destructive: true,
  });
  if (!confirmed) return;

  const btn = card.querySelector('[data-quiz-delete]');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Deleting…';
  }
  setQuizReviewStatus(modal, 'Deleting question…');

  try {
    await deleteQuizQuestion(state.articleId, questionId);
    state.questions = state.questions.filter((row) => row.id !== questionId);
    card.remove();

    const list = modal.querySelector('#quiz-review-list');
    if (list && !state.questions.length) list.innerHTML = quizReviewEmptyMarkup();
    modal.querySelectorAll('[data-quiz-card]').forEach((row, index) => {
      const label = row.querySelector('[data-quiz-index]');
      if (label) label.textContent = `Q${index + 1}`;
    });

    updateQuizReviewSummary(modal, state);
    setQuizReviewStatus(modal, 'Question deleted.', 'success');
  } catch (error) {
    setQuizReviewStatus(modal, `Unable to delete the question: ${friendlyError(error)}`, 'error');
    if (document.body.contains(btn)) {
      btn.disabled = false;
      btn.textContent = 'Delete';
    }
  }
}

async function generateQuizFromReview(modal, state) {
  if (state.loading) {
    setQuizReviewStatus(modal, 'Wait for the question bank to finish loading.', 'info');
    return;
  }
  if (state.generating) return;
  if (isDirty()) {
    setQuizReviewStatus(
      modal,
      'Save the article before generating a quiz so the generator sees your latest text.',
      'error'
    );
    return;
  }

  state.generating = true;
  const buttons = [...modal.querySelectorAll('[data-quiz-generate]')];
  buttons.forEach((btn) => {
    btn.disabled = true;
    btn.textContent = 'Generating…';
  });
  setQuizReviewStatus(
    modal,
    'Generating quiz questions with AI. This can take up to 30 seconds…'
  );

  try {
    const result = await generateArticleQuiz(state.articleId);
    const created = Array.isArray(result?.questions) ? result.questions : [];
    const known = new Set(state.questions.map((question) => question.id));
    const additions = created.filter((question) => !known.has(question.id));
    const hadQuestions = state.questions.length > 0;

    if (additions.length) {
      state.questions.push(...additions);
      if (hadQuestions) appendQuizReviewCards(modal, state, additions);
      else renderQuizReviewList(modal, state);
    }

    const rejected = Number(result?.rejected) || 0;
    const generated = additions.length === 1
      ? '1 question generated'
      : `${additions.length} questions generated`;
    const dropped = rejected ? `; ${rejected} rejected by validation` : '';
    setQuizReviewStatus(
      modal,
      `${generated}${dropped}. Review and activate the questions you want readers to see.`,
      rejected ? 'info' : 'success'
    );
    updateQuizReviewSummary(modal, state);
  } catch (error) {
    setQuizReviewStatus(modal, `Unable to generate questions: ${friendlyError(error)}`, 'error');
  } finally {
    state.generating = false;
    if (document.body.contains(modal)) {
      buttons.forEach((btn) => {
        if (document.body.contains(btn)) {
          btn.disabled = false;
          btn.textContent = 'Generate with AI';
        }
      });
    }
  }
}

async function openQuizReview(article) {
  document.querySelector('#quiz-review-modal')?.remove();

  const opener = document.activeElement;
  const modal = document.createElement('div');
  modal.id = 'quiz-review-modal';
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal modal-quiz-review" role="dialog" aria-modal="true" aria-labelledby="quiz-review-title">
      <header class="modal-head">
        <div>
          <p class="eyebrow">Reader quiz</p>
          <h2 id="quiz-review-title">Review questions</h2>
          <p class="field-hint" id="quiz-review-summary">Loading questions…</p>
          <p id="quiz-review-status" role="status" aria-live="polite" hidden></p>
        </div>
        <div class="quiz-review-toolbar">
          <button class="button button-secondary button-sm" type="button" data-quiz-generate>
            Generate with AI
          </button>
          <button class="button button-secondary button-sm" type="button" data-quiz-close>
            Close
          </button>
        </div>
      </header>
      <div class="modal-body">
        <div id="quiz-review-list" class="quiz-review-list">
          ${loadingMarkup('Loading questions…')}
        </div>
      </div>
    </div>`;

  document.body.appendChild(modal);
  document.body.style.overflow = 'hidden';

  const state = {
    articleId: article.id,
    questions: [],
    loading: true,
    generating: false,
  };

  const close = () => {
    modal.remove();
    document.removeEventListener('keydown', onKey);
    // A preview or confirmation may still be open behind this dialog.
    if (!document.querySelector('.modal-backdrop')) document.body.style.overflow = '';
    opener?.focus?.();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') close();
    if (event.key === 'Tab') trapFocus(modal, event);
  };

  modal.addEventListener('click', async (event) => {
    if (event.target === modal || event.target.closest('[data-quiz-close]')) {
      close();
      return;
    }
    if (event.target.closest('[data-quiz-generate]')) {
      await generateQuizFromReview(modal, state);
      return;
    }
    if (event.target.closest('[data-quiz-retry]')) {
      await loadQuizReview(modal, state);
      return;
    }

    const card = event.target.closest('[data-quiz-card]');
    if (!card) return;
    if (event.target.closest('[data-quiz-save]')) {
      await saveQuizQuestion(modal, state, card);
    } else if (event.target.closest('[data-quiz-toggle]')) {
      await toggleQuizQuestion(modal, state, card);
    } else if (event.target.closest('[data-quiz-delete]')) {
      await deleteQuizQuestionFromReview(modal, state, card);
    }
  });

  document.addEventListener('keydown', onKey);
  await loadQuizReview(modal, state);
  modal.querySelector('[data-quiz-close]')?.focus();
}

/* ------------------------------------------------------------- preview */

function openPreview() {
  document.querySelector('#preview-modal')?.remove();

  collectPayload()
    .then((payload) => {
      const opener = document.activeElement;
      const modal = document.createElement('div');
      modal.id = 'preview-modal';
      modal.className = 'modal-backdrop';

      const featuredHero = payload.featured_image
        ? `<div class="preview-hero-image"><img src="${escapeHtml(payload.featured_image)}" alt="Featured image preview" /></div>`
        : '';

      modal.innerHTML = `
        <div class="modal modal-preview" role="dialog" aria-modal="true" aria-labelledby="preview-title">
          <header class="modal-head">
            <div>
              <p class="eyebrow">Preview — not yet saved</p>
              <h2 id="preview-title">${escapeHtml(payload.title || 'Untitled')}</h2>
            </div>
            <div class="preview-controls">
              <div class="preview-device-switcher" role="group" aria-label="Preview width">
                <button class="preview-device-btn is-active" type="button" data-width="100%" title="Desktop">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
                </button>
                <button class="preview-device-btn" type="button" data-width="768px" title="Tablet">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12" y2="18"/></svg>
                </button>
                <button class="preview-device-btn" type="button" data-width="375px" title="Mobile">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>
                </button>
              </div>
              <button class="button button-secondary" type="button" data-close>Close</button>
            </div>
          </header>
          <div class="modal-body">
            <div class="preview-frame" id="preview-frame">
              ${featuredHero}
              ${payload.excerpt ? `<p class="article-excerpt">${escapeHtml(payload.excerpt)}</p>` : ''}
              <div class="article-content article-preview">${renderArticleContent(payload.content)}</div>
              ${videoMarkup(payload.video_url, { title: payload.title })}
            </div>
          </div>
        </div>`;

      document.body.appendChild(modal);
      document.body.style.overflow = 'hidden';

      // The preview is rebuilt from the editor's blocks, so the snippets are
      // fresh DOM and must be highlighted after insertion.
      highlightSnippets(modal);

      // Device-width switcher
      const frame = modal.querySelector('#preview-frame');
      for (const btn of modal.querySelectorAll('.preview-device-btn')) {
        btn.addEventListener('click', () => {
          for (const sibling of modal.querySelectorAll('.preview-device-btn')) sibling.classList.remove('is-active');
          btn.classList.add('is-active');
          if (frame) frame.style.maxWidth = btn.dataset.width;
        });
      }

      const close = () => {
        modal.remove();
        document.body.style.overflow = '';
        document.removeEventListener('keydown', onKey);
        opener?.focus?.();
      };
      const onKey = (event) => {
        if (event.key === 'Escape') close();
        if (event.key === 'Tab') trapFocus(modal, event);
      };

      modal.querySelector('[data-close]').addEventListener('click', close);
      modal.addEventListener('click', (event) => {
        if (event.target === modal) close();
      });
      document.addEventListener('keydown', onKey);
      modal.querySelector('[data-close]').focus();
    })
    .catch((error) => statusMessage(`Unable to build preview: ${friendlyError(error)}`, 'error'));
}

/* ------------------------------------------------------------ bootstrap */

document.addEventListener('DOMContentLoaded', async () => {
  initNavbar();
  app.innerHTML = loadingMarkup('Verifying access…');

  if (!(await guard())) return;

  if (!window.location.hash) window.location.hash = '#/';

  installUnloadGuard();

  // A hash change that arrives while the first view is still loading has no
  // listener yet, so it used to be dropped: the panel finished rendering the
  // route it started with while the URL named the new one — exactly the state
  // that makes "New article" look like it reopened the article being edited.
  // Render once, then reconcile if the URL moved underneath that render.
  const hashAtBoot = window.location.hash;
  await renderRoute();
  if (window.location.hash !== hashAtBoot) await renderRoute();

  // The route as it was *before* a `hashchange`, since `parseRoute` can only
  // report the destination once the hash has already changed.
  let leavingFrom = parseRoute();
  // Set while a cancelled navigation is being rolled back. Restoring the old
  // URL fires `hashchange` again, and re-rendering there would discard the
  // unsaved work the author just chose to keep.
  let skipNextHashRender = false;

  // `hashchange` covers in-app anchor clicks and browser back/forward alike,
  // which is where the unsaved-changes prompt belongs: `beforeunload` never
  // fires for a hash change.
  window.addEventListener('hashchange', async () => {
    if (skipNextHashRender) {
      skipNextHashRender = false;
      return;
    }

    const next = parseRoute();

    // Only prompt when the author is actually leaving the article they loaded,
    // so re-entering the same form does not raise a false alarm.
    if (leavingFrom.view === 'article-form' && !isSameForm(leavingFrom, next)) {
      const discard = await confirmDiscard();
      if (!discard) {
        const restore = leavingFrom.id === null
          ? '#/articles/new'
          : `#/articles/${leavingFrom.id}/edit`;
        if (window.location.hash !== restore) {
          skipNextHashRender = true;
          window.location.hash = restore;
        }
        return;
      }
      markClean();
    }

    leavingFrom = next;
    await renderRoute();
  });
});
