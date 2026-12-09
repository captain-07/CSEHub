import { logoutUser } from './auth.js';
import { initAuth, subscribeAuth } from './auth-state.js';
import { getArticles, normalizePage } from './api/articles.js';
import { escapeHtml, formatPrice, safeUrl } from './renderer.js';
import { initThemeToggle } from './theme.js';

/**
 * Injects the shared navigation bar into any `.site-header` element and keeps it
 * in sync with authentication state.
 *
 * The Admin link is rendered only when the backend profile reports
 * `is_admin`. That is a UX affordance only — `admin.js` re-checks the same
 * value, and the API independently enforces `IsAdminUser`.
 */

/** Works whether or not the host serves clean URLs (`/articles` vs `/articles.html`). */
function currentPage() {
  const path = window.location.pathname;
  const file = path.split('/').filter(Boolean).pop() || 'index.html';
  return file.replace(/\.html$/, '') || 'index';
}

function initials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[1][0]).toUpperCase();
}

function avatarMarkup(avatarUrl, name) {
  const url = safeUrl(avatarUrl);
  if (url) {
    return `<img class="user-avatar" src="${escapeHtml(url)}" alt="" referrerpolicy="no-referrer" />`;
  }
  return `<span class="user-avatar user-avatar-initials" aria-hidden="true">${escapeHtml(initials(name))}</span>`;
}

function searchFormMarkup() {
  return `
    <li class="nav-search">
      <form role="search" action="articles.html" method="get" class="nav-search-form">
        <label class="sr-only" for="nav-search-input">Search articles</label>
        <input
          class="nav-search-input"
          id="nav-search-input"
          type="search"
          name="search"
          placeholder="Search articles…"
          autocomplete="off"
        />
      </form>
    </li>`;
}

export function initNavbar() {
  const header = document.querySelector('.site-header');
  if (!header) return;

  header.innerHTML = `
    <div class="container">
      <a class="brand" href="index.html">
        <img class="brand-logo" src="logo.svg" alt="CSEHub" width="1939" height="811" />
      </a>
      <div class="header-mobile-actions">
        <button class="mobile-search-trigger" type="button" aria-label="Search articles" title="Search articles (Ctrl+K)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
        </button>
        <button class="mobile-nav-toggle" type="button" aria-label="Toggle navigation" aria-expanded="false" aria-haspopup="true" aria-controls="nav-menu">☰</button>
      </div>
      <nav aria-label="Primary navigation">
        <ul class="nav-menu" id="nav-menu"></ul>
      </nav>
    </div>`;

  const menu = header.querySelector('#nav-menu');
  const toggle = header.querySelector('.mobile-nav-toggle');
  const mobileSearchBtn = header.querySelector('.mobile-search-trigger');
  mobileSearchBtn?.addEventListener('click', () => openSearchPalette());

  // Shared by the toggle, the outside-click handler and Escape: the menu is a
  // single open/close state, so its bookkeeping lives in one place.
  const closeMenu = () => {
    menu.classList.remove('active');
    document.body.classList.remove('nav-open');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '☰';
  };

  toggle.addEventListener('click', () => {
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    const nextState = !expanded;
    toggle.setAttribute('aria-expanded', String(nextState));
    toggle.textContent = nextState ? '✕' : '☰';
    menu.classList.toggle('active', nextState);
    document.body.classList.toggle('nav-open', nextState);
  });

  // Click outside the open menu dismisses it — expected behaviour for an
  // overlay-style navigation.
  document.addEventListener('click', (event) => {
    if (!menu.classList.contains('active')) return;
    if (event.target === toggle || toggle.contains(event.target) || menu.contains(event.target)) return;
    closeMenu();
  });

  // Escape closes the menu and hands focus back to the control that opened it,
  // instead of leaving the keyboard user stranded after the menu disappears.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.classList.contains('active')) {
      closeMenu();
      toggle.focus();
      return;
    }

    // Focus trap inside open mobile menu
    if (event.key === 'Tab' && menu.classList.contains('active')) {
      const focusable = [toggle, ...menu.querySelectorAll('a, button, input')].filter(
        (el) => !el.disabled && el.offsetParent !== null
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  // Close the mobile menu after following a link inside it.
  menu.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeMenu();
  });

  subscribeAuth((state) => renderMenu(menu, state));
  initAuth();
  initThemeToggle();
  initBackToTop();
  initGlobalShortcuts();
}

function initGlobalShortcuts() {
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openSearchPalette();
      return;
    }

    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const active = document.activeElement;
      const isEditable = active && (
        active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        active.isContentEditable ||
        Boolean(active.closest('.codex-editor')) ||
        Boolean(active.closest('[contenteditable="true"]'))
      );
      if (isEditable) return;

      const pageSearch = document.querySelector('.filters input[name="search"]');
      if (pageSearch) {
        event.preventDefault();
        pageSearch.focus();
        pageSearch.select?.();
        return;
      }

      event.preventDefault();
      openSearchPalette();
    } else if (event.key === 'Escape') {
      const active = document.activeElement;
      if (active && (active.id === 'nav-search-input' || active.name === 'search')) {
        active.blur();
      }
    }
  });
}

let searchPaletteToken = 0;

function openSearchPalette() {
  let dialog = document.querySelector('#search-palette');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'search-palette';
    dialog.className = 'search-palette';
    dialog.setAttribute('aria-label', 'Quick article search');
    dialog.innerHTML = `
      <div class="search-palette-inner">
        <div class="search-palette-header">
          <svg class="search-palette-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
          <input class="search-palette-input" id="search-palette-input" type="search" placeholder="Search articles, algorithms, topics…" autocomplete="off" />
          <button class="search-palette-close" type="button" aria-label="Close search">&times;</button>
        </div>
        <div class="search-palette-results" id="search-palette-results" role="listbox" aria-label="Search results">
          <p class="search-palette-empty">Type to search across all CSEHub articles.</p>
        </div>
        <div class="search-palette-footer">
          <span><kbd>↑</kbd> <kbd>↓</kbd> navigate · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close</span>
        </div>
      </div>`;
    document.body.appendChild(dialog);

    const input = dialog.querySelector('#search-palette-input');
    const resultsBox = dialog.querySelector('#search-palette-results');
    const closeBtn = dialog.querySelector('.search-palette-close');
    let timer = null;
    let activeIndex = -1;

    const closePalette = () => {
      if (dialog.open) dialog.close();
    };

    closeBtn.addEventListener('click', closePalette);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closePalette();
    });
    dialog.addEventListener('close', () => {
      clearTimeout(timer);
      searchPaletteToken += 1;
    });

    const updateActiveItem = () => {
      const items = [...resultsBox.querySelectorAll('.search-palette-item')];
      items.forEach((item, index) => {
        const selected = index === activeIndex;
        item.classList.toggle('is-active', selected);
        item.setAttribute('aria-selected', String(selected));
        if (selected) item.scrollIntoView({ block: 'nearest' });
      });
    };

    input.addEventListener('keydown', (event) => {
      const items = [...resultsBox.querySelectorAll('.search-palette-item')];
      if (event.key === 'ArrowDown' && items.length) {
        event.preventDefault();
        activeIndex = (activeIndex + 1) % items.length;
        updateActiveItem();
      } else if (event.key === 'ArrowUp' && items.length) {
        event.preventDefault();
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        updateActiveItem();
      } else if (event.key === 'Enter') {
        if (activeIndex >= 0 && items[activeIndex]) {
          event.preventDefault();
          items[activeIndex].click();
        } else if (input.value.trim()) {
          event.preventDefault();
          window.location.href = `articles.html?search=${encodeURIComponent(input.value.trim())}`;
        }
      }
    });

    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      activeIndex = -1;
      if (!q) {
        searchPaletteToken += 1;
        resultsBox.innerHTML = '<p class="search-palette-empty">Type to search across all CSEHub articles.</p>';
        return;
      }

      resultsBox.innerHTML = '<p class="search-palette-empty">Searching…</p>';
      timer = setTimeout(async () => {
        const token = ++searchPaletteToken;
        try {
          const data = await getArticles({ search: q, page: 1 });
          if (token !== searchPaletteToken) return;
          const page = normalizePage(data);
          const items = page.results.slice(0, 6);
          if (!items.length) {
            resultsBox.innerHTML = `<p class="search-palette-empty">No articles matching “${escapeHtml(q)}”.</p>`;
            return;
          }
          resultsBox.innerHTML = `
            ${items.map((article, idx) => {
              const href = `article.html?slug=${encodeURIComponent(article.slug || article.id)}`;
              const cat = article.category?.name || 'General';
              const rt = article.reading_time || '';
              const price = article.is_paid ? formatPrice(article.price) : '';
              return `
                <a class="search-palette-item" href="${href}" role="option" aria-selected="false" data-index="${idx}">
                  <span class="search-palette-item-title">${escapeHtml(article.title)}</span>
                  <span class="search-palette-item-meta">
                    ${article.is_paid ? `<span class="search-palette-badge">${price ? escapeHtml(price) : 'Paid'}</span>` : ''}
                    <span>${escapeHtml(cat)}</span>
                    ${rt ? `<span>· ${escapeHtml(rt)}</span>` : ''}
                  </span>
                </a>`;
            }).join('')}
            <a class="search-palette-all" href="articles.html?search=${encodeURIComponent(q)}">
              See all ${page.count} ${page.count === 1 ? 'result' : 'results'} in library →
            </a>`;
        } catch {
          if (token !== searchPaletteToken) return;
          resultsBox.innerHTML = `<p class="search-palette-empty">Search unavailable right now. Press Enter to search in the library.</p>`;
        }
      }, 240);
    });
  }

  if (!dialog.open) dialog.showModal();
  const input = dialog.querySelector('#search-palette-input');
  input?.focus();
  input?.select();
}

function initBackToTop() {
  if (document.querySelector('.back-to-top')) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'back-to-top';
  btn.setAttribute('aria-label', 'Back to top');
  btn.title = 'Back to top';
  btn.innerHTML = `
    <svg class="back-to-top-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <polyline points="18 15 12 9 6 15"></polyline>
    </svg>`;
  document.body.appendChild(btn);

  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      const scrollY = window.scrollY || document.documentElement.scrollTop;
      btn.classList.toggle('is-visible', scrollY > 350);
      ticking = false;
    });
  };

  window.addEventListener('scroll', onScroll, { passive: true });

  btn.addEventListener('click', () => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: prefersReduced ? 'instant' : 'smooth' });
  });
}

function renderMenu(menu, state) {
  const { ready, user, profile } = state;
  const page = currentPage();
  const active = (name) => (page === name ? ' active' : '');

  const primaryLinks = `
    <li><a class="nav-link${active('articles')}" href="articles.html">Articles</a></li>
    <li><a class="nav-link${active('categories')}" href="categories.html">Categories</a></li>
    ${searchFormMarkup()}`;

  if (!ready) {
    menu.innerHTML = `${primaryLinks}<li class="nav-link nav-loading">Loading account…</li>`;
    return;
  }

  if (!user) {
    // Google is the only sign-in method the site offers, so the link says so
    // rather than implying a password form that does not exist.
    menu.innerHTML = `
      ${primaryLinks}
      <li><a class="button button-primary nav-signin${active('login')}" href="login.html">Sign in with Google</a></li>`;
    return;
  }

  const displayName = profile?.display_name || profile?.username || user.email?.split('@')[0] || 'Student';
  const avatar = avatarMarkup(profile?.avatar_url || user.user_metadata?.avatar_url, displayName);

  menu.innerHTML = `
    ${primaryLinks}
    ${profile?.is_admin ? `<li><a class="nav-link${active('admin')}" href="admin.html">Admin</a></li>` : ''}
    <li>
      <a class="nav-link user-profile-badge${active('profile')}" href="profile.html" title="${escapeHtml(displayName)}">
        ${avatar}
        <span class="user-name">${escapeHtml(displayName)}</span>
      </a>
    </li>
    <li><button class="nav-link nav-logout" type="button" id="logout-link">Logout</button></li>`;

  const logoutBtn = menu.querySelector('#logout-link');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async (event) => {
      event.preventDefault();
      logoutBtn.disabled = true;
      try {
        await logoutUser();
      } catch (error) {
        console.error('Logout failed', error);
        logoutBtn.disabled = false;
      }
    });
  }
}