# CSEHub frontend

Dependency-free static client for CSEHub. No build step, no bundler, no npm
install — plain ES modules and CSS.

## Run locally

From the repository root:

```powershell
python -m http.server 3000 --directory frontend
```

Open `http://localhost:3000`. Run Django separately on port 8000.

`js/config.js` automatically targets `http://127.0.0.1:8000` when the page is
served from localhost, and the deployed API otherwise.

## Configuration

`js/config.js` holds the public values. Override any of them by defining a
global before the module scripts load:

```html
<script>
  window.CSEHUB_API_BASE_URL = "http://127.0.0.1:8000";
  window.CSEHUB_SUPABASE_URL = "https://your-project.supabase.co";
  window.CSEHUB_SUPABASE_ANON_KEY = "sb_publishable_…";
  window.CSEHUB_GA_ID = "G-XXXXXXXXXX";
</script>
```

`API_BASE_URL` may be either the backend origin or its `/api` URL; pagination
links returned by DRF are followed directly and never produce `/api/api/...`.

> Only the Supabase **publishable** (or legacy `anon`) key belongs here. The
> service-role key and the JWT secret must never be shipped to a browser.

## Architecture

One implementation per concern:

| Concern          | File                                          |
| ---------------- | --------------------------------------------- |
| HTTP client      | `js/api.js`                                   |
| Endpoint bindings| `js/api/articles.js`, `js/api/session.js`, `js/api/users.js`, `js/api/payments.js` |
| Supabase client  | `js/supabase.js`                              |
| Auth state       | `js/auth-state.js`                            |
| OAuth / logout   | `js/auth.js`                                  |
| Article rendering| `js/renderer.js`                              |
| Analytics        | `js/analytics.js`                             |
| Navbar           | `js/navbar.js`                                |
| Admin panel      | `js/admin.js` (hash-routed)                   |
| Editor tools     | `js/editor-tools/registry.js` (+ `code-block`, `list-block`, `link-block`) |

### Editor tools and save safety

`js/editor-tools/registry.js` is the single source of truth for which block types
the admin editor can edit. Tool availability is measured, not declared: a CDN
script that fails to load or renames its export makes that block type
*unavailable*, and the registry reports it.

That matters because Editor.js silently drops blocks whose tool is missing when
it saves — it renders them as `ce-stub` placeholders and then omits them from the
saved document. Before saving an existing article the panel compares the block
types in the stored document against the tools that actually loaded; if any
cannot be represented it refuses the save, names the block types, and leaves the
article untouched.

Two block types are local tools rather than CDN packages:

* **code** — `@editorjs/code` saves only `{code}` and drops the stored
  `language` that `js/renderer.js` and the API both rely on.
* **list** — neither `@editorjs/list` release reads the stored item shape
  `items: [{ content }]`. list 2.x throws while rendering it; list 1.x renders
  and re-saves it as `[object Object]`. `js/editor-tools/list-block.js` adapts
  list 1.x at the boundary so the stored schema is unchanged.

### Login sessions

`js/api/session.js` is the client half of the admin login log. `auth-state.js`
pings on page load, on tab focus and every 10 minutes while signed in, and
`auth.js` ends the session *before* `supabase.auth.signOut()` clears the bearer
token. The backend keys rows by Supabase's `session_id`, so a refresh or a second
tab refreshes the same login rather than inventing one. A closed tab cannot send
a logout, so the backend treats a session with no heartbeat for
`SESSION_ACTIVE_WINDOW_MINUTES` (default 30) as expired. The admin panel's
`#/logins` page lists active sessions and the full history.

### Banning accounts

`js/api/users.js` backs the admin panel's `#/users` page. A ban is a backend
flag enforced on every authenticated request, so it takes effect on the reader's
next call rather than when their Supabase token expires; the panel also closes
their open login sessions. Banning is admin-only, and the panel and the server
both refuse to ban the signed-in editor or another staff account. The optional
reason is shown beside the account. Unbanning restores access but does not reopen
sessions that were ended by the ban.

### Payments

`js/api/payments.js` backs the admin panel's `#/payments` page. It lists every
checkout attempt — `paid`, `created`, `failed` and `refunded` — with the buyer,
article, amount, provider ids, receipt and contact, plus stat cards for money
collected and refunded. A **Details** button opens the full record. The page is
read-only: a settlement is changed by the checkout/webhook paths, and the Django
admin's `Purchase` form is the deliberate repair hatch for a webhook that never
arrived. Amounts are sent as the exact `amount_paise` the provider was told and
as a formatted `amount`, so the client never recomputes money.

### XSS

`js/renderer.js` is the only place article content becomes HTML. Every value is
escaped; block types are dispatched through an allow-list; heading levels are
clamped; URLs are restricted to `http(s)`; and inline markup inside block text
(Editor.js bold/italic/link/inline-code) is re-admitted only from a small tag
list, with attributes stripped. Nothing injects untrusted HTML.

## Analytics

`js/analytics.js` is a single GA4 tag, loaded by the five public pages
(`index`, `articles`, `article`, `categories`, `profile`); `admin.html` and
`login.html` load nothing.

Paste the **Measurement ID** from GA4 (Admin → Data streams → your web stream)
into `GA_MEASUREMENT_ID` in `js/config.js`, or set `window.CSEHUB_GA_ID` before
the modules load. Leave it empty and nothing loads; localhost is skipped either
way.

There are no custom events. GA4's **Enhanced measurement** supplies page views,
referrers, devices, scroll depth, outbound clicks and site search — the library
uses `?search=`, which GA4 recognises. Leave Enhanced measurement enabled in the
data stream settings.

GA4 sets cookies. If you serve readers in the EU/UK, you need a consent banner
before this is lawful; none is included.

## Search engines

| Concern | Where it lives |
| --- | --- |
| Canonical, `og:url`, JSON-LD | `js/seo.js` (article metadata: `js/article.js`) |
| Crawl rules | `api/robots.js` → `/robots.txt` |
| URL list | `api/sitemap.js` → `/sitemap.xml` |
| Social card | `og-image.png` (1200×630) |

Every public page declares itself with `data-page` on `<body>` (`home`,
`library`, `categories`, `article`); `seo.js` reads it and writes the page's
canonical URL, `og:url` and structured data. Absolute URLs come from
`location.origin` at run time, so the production domain, a preview deployment
and `localhost:3000` are each canonical for themselves without configuration.

`robots.txt` and `sitemap.xml` are Vercel Functions rather than files, because a
static sitemap could only list the articles that existed on the last frontend
deploy. They are reached through the rewrites in `vercel.json` and are written
as CommonJS (this directory has no `package.json`, so `.js` is CommonJS here).
That means **the Vercel project root must be `frontend/`**, the same requirement
the rest of the site already has.

The sitemap asks the API for articles; set `CSEHUB_API_BASE_URL` in the Vercel
project to point it somewhere other than the deployed Render API.

`login`, `profile`, `admin` and `404` are `noindex, nofollow` and are absent
from the sitemap.

After deploying, submit `https://<your-domain>/sitemap.xml` once in Google Search
Console (and Bing Webmaster Tools) — `robots.txt` points at it, but a fresh
property is not crawled until it is submitted.

## Supabase redirect URLs

OAuth lands back on `index.html`. Add every frontend origin to
**Authentication → URL Configuration → Redirect URLs** in the Supabase dashboard.