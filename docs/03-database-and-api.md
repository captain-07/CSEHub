# Database Design & Chapter 5: System Implementation

---

# Part A — Database Design & Data Dictionary

## A.1 Database Configuration

`backend/core/settings.py` selects the database in this order:

1. `TEST_DATABASE_URL` if set;
2. `DATABASE_URL` if set (preferred for Render/Docker);
3. individual `DB_NAME` / `DB_USER` / `DB_PASSWORD` / `DB_HOST` / `DB_PORT` (local fallback).

During `manage.py test`, when `TEST_DATABASE_URL` is unset, the default database is **SQLite `:memory:`**. Production and Docker Compose use **PostgreSQL 16** with the `psycopg` (v3) driver.

All tables use `BigAutoField` primary keys (`DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"`). Framework tables (`auth_*`, `django_admin_log`, `django_session`, `django_migrations`, `django_content_type`) are managed by Django and not described below.

## A.2 Table Inventory

| # | Table | Django model | App |
| :--- | :--- | :--- | :--- |
| 1 | `users_user` | `User` (extends `AbstractUser`) | `users` |
| 2 | `users_usersession` | `UserSession` | `users` |
| 3 | `articles_category` | `Category` | `articles` |
| 4 | `articles_tag` | `Tag` | `articles` |
| 5 | `articles_article` | `Article` | `articles` |
| 6 | `articles_articletag` | `ArticleTag` | `articles` |
| 7 | `articles_codesnippet` | `CodeSnippet` | `articles` |
| 8 | `articles_quizquestion` | `QuizQuestion` | `articles` |
| 9 | `articles_articlereaction` | `ArticleReaction` | `articles` |
| 10 | `payments_purchase` | `Purchase` | `payments` |
| 11 | `payments_paymentevent` | `PaymentEvent` | `payments` |
| 12 | `chatbot_conversation` | `Conversation` | `chatbot` |
| 13 | `chatbot_message` | `Message` | `chatbot` |

## A.3 `users_user`

`apps/users/models.py` — custom user model (`AUTH_USER_MODEL = "users.User"`), `USERNAME_FIELD = "email"`, `REQUIRED_FIELDS = ["username"]`.

| Column | Django field / DB type | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `BigAutoField` | PK | Identity |
| `password` | `CharField(128)` | inherited | Unused for Google users; Django-compatible hash |
| `last_login` | `DateTimeField` | null | Inherited (`AbstractUser`) |
| `is_superuser` | `BooleanField` | default `False` | Full admin |
| `username` | `CharField(150)` | unique | Generated/derived handle |
| `first_name`, `last_name` | `CharField(150)` | blank | Inherited, not used by the UI |
| `email` | `EmailField(254)` | **unique** | Login identifier |
| `is_staff` | `BooleanField` | default `False` | Editor/admin access |
| `is_active` | `BooleanField` | default `True` | General account switch |
| `date_joined` | `DateTimeField` | auto | Account creation |
| `supabase_uid` | `UUIDField` | **unique**, null, blank | Supabase `sub` identity |
| `avatar_url` | `URLField(200)` | blank | Google avatar or custom |
| `display_name` | `CharField(100)` | blank | Public byline / profile name |
| `is_banned` | `BooleanField` | default `False` | Local moderation flag |
| `banned_at` | `DateTimeField` | null, blank | When the ban was applied |
| `ban_reason` | `CharField(255)` | blank | Editor's note |

## A.4 `users_usersession`

One row per Supabase sign-in session, keyed by the verified `session_id` claim.

| Column | Field | Constraints | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `BigAutoField` | PK | Identity |
| `user_id` | `FK users_user` | `CASCADE`, `related_name="login_sessions"` | Session owner |
| `session_key` | `CharField(64)` | **unique** | Supabase session id (or fallback body key) |
| `ip_address` | `GenericIPAddressField` | null, blank | First-seen client IP |
| `user_agent` | `CharField(512)` | blank | Browser string |
| `logged_in_at` | `DateTimeField` | default `timezone.now` | First contact |
| `last_seen_at` | `DateTimeField` | default `timezone.now` | Updated by heartbeat |
| `logged_out_at` | `DateTimeField` | null, blank | Explicit logout or ban |

**Indexes:** `(logged_out_at, last_seen_at)`, `(user, -last_seen_at)`.
**Derived property:** `is_active` = not logged out **and** `last_seen_at >= now − SESSION_ACTIVE_WINDOW_MINUTES` (default 30).

## A.5 `articles_category`

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `name` | `CharField(100)` | **unique** |
| `slug` | `SlugField(50)` | **unique** |

Ordering: `name`. A category may not be deleted while it owns tags (`PROTECT` → API `409`).

## A.6 `articles_tag`

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `name` | `CharField(50)` | **unique** |
| `slug` | `SlugField(50)` | **unique** |
| `category_id` | `FK articles_category` | `on_delete=PROTECT`, `related_name="tags"` |

Ordering: `name`. Names and slugs are globally unique; the category is required.

## A.7 `articles_article`

| Column | Field | Constraints / default | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `BigAutoField` | PK | Identity |
| `title` | `CharField(255)` | required | Headline |
| `slug` | `SlugField(255)` | **unique** | URL / API lookup |
| `content` | `JSONField` | `default=dict` | Editor.js document |
| `excerpt` | `TextField` | blank | Card teaser and paywall pitch |
| `featured_image` | `URLField(200)` | blank | Cover URL |
| `video_url` | `URLField(200)` | blank | Optional YouTube/Vimeo link |
| `category_id` | `FK articles_category` | `SET_NULL`, null | Subject |
| `author_id` | `FK users_user` | `SET_NULL`, null | Author |
| `tags` | `M2M Tag` via `ArticleTag` | blank | Topic tags |
| `is_published` | `BooleanField` | default `False` | Draft vs public |
| `is_featured` | `BooleanField` | default `False` | Home page spotlight |
| `is_paid` | `BooleanField` | default `False` | Paywall applies |
| `price` | `DecimalField(8,2)` | default `0` | Price in INR (rupees) |
| `like_count` | `PositiveIntegerField` | default `0` | Denormalised likes |
| `dislike_count` | `PositiveIntegerField` | default `0` | Denormalised dislikes |
| `view_count` | `PositiveIntegerField` | default `0` | Denormalised reads |
| `created_at` | `DateTimeField` | `auto_now_add` | Created |
| `updated_at` | `DateTimeField` | `auto_now` | Last save |

**Ordering:** `-created_at`.
**Indexes:** `(-is_published, -created_at)`, `(is_featured)`.
**Check constraint:** `article_paid_price_minimum` → `is_paid = false OR price >= 1`.
**Invariants:**
- `like_count` / `dislike_count` are written **only** by `ArticleReactionManager.set_reaction`; `manage.py recompute_reaction_counts` repairs drift.
- `view_count` is written **only** by `Article.record_view()`, which uses `F("view_count") + 1` through `QuerySet.update()`. There is no per-view row and no repair command.
- `price` is retained when `is_paid` is false; the constraint only applies in the paid state.

## A.8 `articles_articletag`

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `article_id` | `FK articles_article` | `CASCADE` |
| `tag_id` | `FK articles_tag` | `CASCADE` |

**Unique:** `(article, tag)`.

## A.9 `articles_codesnippet`

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `article_id` | `FK articles_article` | `CASCADE`, `related_name="code_snippets"` |
| `language` | `CharField(50)` | required |
| `code` | `TextField` | required |
| `order` | `PositiveIntegerField` | default `0` |

Ordering: `order`. The write serializer rejects duplicate `order` values in one payload.

## A.10 `articles_quizquestion`

| Column | Field | Constraints / default | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `BigAutoField` | PK | Identity |
| `article_id` | `FK articles_article` | `CASCADE`, `related_name="quiz_questions"` | Parent article |
| `prompt` | `TextField` | required | Question stem |
| `option_a` … `option_d` | `CharField(300)` | required; non-blank and distinct via `clean()` | Four choices |
| `correct_option` | `PositiveSmallIntegerField` | choices `0..3` | Answer index |
| `explanation` | `TextField` | blank | Shown after grading only |
| `difficulty` | `CharField(12)` | `beginner` / `intermediate` / `advanced`, default `intermediate` | Reader badge |
| `is_active` | `BooleanField` | default `True` | Reader-visible or draft |
| `source` | `CharField(10)` | `manual` / `ai`, default `manual` | Provenance |
| `ai_model` | `CharField(100)` | blank | Model id for AI rows |
| `created_at` | `DateTimeField` | `auto_now_add` | Created |

Ordering: `id`.
**Check constraint:** `quiz_correct_option_range` → `correct_option BETWEEN 0 AND 3`.
**No attempt table:** grading is stateless and writes nothing.

## A.11 `articles_articlereaction`

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `article_id` | `FK articles_article` | `CASCADE`, `related_name="reactions"` |
| `user_id` | `FK users_user` | `CASCADE`, `related_name="article_reactions"` |
| `value` | `CharField(10)` | `like` / `dislike` |
| `created_at` | `DateTimeField` | `auto_now_add` |
| `updated_at` | `DateTimeField` | `auto_now` |

**Unique:** `(article, user)`. Clearing a reaction deletes the row; `none` is accepted on the wire but never stored.

## A.12 `payments_purchase`

One row per checkout **attempt**, not one per reader/article.

| Column | Field | Constraints / default | Purpose |
| :--- | :--- | :--- | :--- |
| `id` | `BigAutoField` | PK | Identity |
| `user_id` | `FK users_user` | `CASCADE`, `related_name="purchases"` | Buyer |
| `article_id` | `FK articles_article` | `CASCADE`, `related_name="purchases"` | Article |
| `provider` | `CharField(20)` | default `razorpay` | Gateway |
| `provider_order_id` | `CharField(100)` | **unique**, null, blank | Razorpay order (null for comps) |
| `provider_payment_id` | `CharField(100)` | blank, **db_index** | Payment id for refunds |
| `contact` | `CharField(20)` | blank | Phone captured from the sheet |
| `amount_paise` | `PositiveIntegerField` | required | Exact integer told to Razorpay |
| `currency` | `CharField(3)` | default `INR` | Currency |
| `status` | `CharField(12)` | `created` / `paid` / `failed` / `refunded`, default `created`, **db_index** | Settlement state |
| `receipt` | `CharField(100)` | **unique**, default `csehub-<uuid hex>` | Our idempotency key |
| `created_at` | `DateTimeField` | `auto_now_add` | Attempt time |
| `paid_at` | `DateTimeField` | null | Settlement time |

**Ordering:** `-created_at`.
**Index:** `(user, article, status)` — the access-check query.
**State transitions (only writers):** `record_payment()` → `paid` unless already `paid`/`refunded`; `mark_refunded()` → `refunded` from any non-refunded state; `mark_failed()` → `failed` only from `created`.

## A.13 `payments_paymentevent`

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `provider` | `CharField(20)` | default `razorpay` |
| `event_id` | `CharField(100)` | **unique** (webhook idempotency key) |
| `event_type` | `CharField(60)` | required |
| `payload` | `JSONField` | default `dict`, raw body |
| `received_at` | `DateTimeField` | `auto_now_add` |
| `processed_at` | `DateTimeField` | null until applied |

Ordering: `-received_at`. A delivery is recorded **before** it is applied; a failed apply leaves `processed_at` null and returns `500` so Razorpay retries.

## A.14 `chatbot_conversation` and `chatbot_message`

**`Conversation`**

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `user_id` | `FK users_user` | `CASCADE`, `related_name="conversations"` |
| `article_id` | `FK articles_article` | `CASCADE`, `related_name="conversations"` |
| `created_at` | `DateTimeField` | `auto_now_add` |

Ordering: `-created_at`. **Unique:** `(user, article)`.

**`Message`**

| Column | Field | Constraints |
| :--- | :--- | :--- |
| `id` | `BigAutoField` | PK |
| `conversation_id` | `FK chatbot_conversation` | `CASCADE`, `related_name="messages"` |
| `role` | `CharField(10)` | `user` / `assistant` |
| `content` | `TextField` | required |
| `created_at` | `DateTimeField` | `auto_now_add` |

Ordering: `created_at`.

---

# Part B — Chapter 5: System Implementation

## 5.1 Frontend Structure (`frontend/`)

Static site: 7 functional pages + `404.html`, 11 CSS files, 23 top-level ES modules plus 4 API bindings and 4 editor-tool modules. No build step.

### Pages

| File | URL | Purpose |
| :--- | :--- | :--- |
| `index.html` | `/` | Hero, continue-reading rail (localStorage), featured lessons, recent articles, categories, feature overview |
| `articles.html` | `/articles` | Library: search, category/tag filters, ordering, pagination, active-filter chips |
| `article.html` | `/article?slug=…` (`?id=` fallback) | Reader: progress bar, TOC, font size, share, reactions, video, quiz, assistant, paywall, PDF |
| `categories.html` | `/categories` | Subject grid and grouped tag cloud |
| `login.html` | `/login` | Google OAuth entry, redirect handling |
| `profile.html` | `/profile` | Profile edit and “My Purchased Lessons” |
| `admin.html` | `/admin` | Hash-routed staff panel |
| `404.html` | any unknown | Static not-found page |

### Admin hash routes (`frontend/js/admin.js::parseRoute`)

`#/` dashboard · `#/articles` list · `#/articles/new` create · `#/articles/:id/edit` edit · `#/taxonomy` categories & tags · `#/logins` login log · `#/users` accounts · `#/payments` transactions.

### Key modules

| Module | Responsibility |
| :--- | :--- |
| `js/config.js` | `API_BASE_URL` (localhost → `127.0.0.1:8000`, otherwise the deployed Render URL), Supabase URL/publishable key, GA4 id; all overridable by `window.CSEHUB_*` globals |
| `js/api.js` | `apiFetch` (bearer header, 30 s default timeout, one retry for GET/HEAD on 502/503/504, `responseType: "blob"`), `apiStream` + `readServerEvents`, `friendlyError`, `ApiError` |
| `js/api/articles.js`, `session.js`, `users.js`, `payments.js` | Endpoint bindings and pagination normalisation |
| `js/supabase.js`, `auth.js`, `auth-state.js` | Supabase client, Google sign-in/out, auth state, 10-minute heartbeat on load/focus |
| `js/renderer.js` | The only article→HTML path: escaping, block allow-list, inline-tag allow-list, URL checks, video id derivation, code highlighting hooks |
| `js/article.js` | Reader composition: progress, TOC, reading size, share, reactions, quiz, assistant trigger, paywall, PDF, view counting |
| `js/articles.js`, `home.js`, `categories.js` | Library, home rails, category/tag browsing |
| `js/quiz.js`, `chat.js`, `reactions.js`, `share.js`, `download.js`, `payments.js` | Feature controllers |
| `js/profile.js`, `login.js`, `admin.js` | Account, sign-in, staff panel |
| `js/navbar.js`, `theme.js`, `toast.js`, `analytics.js` | Shared chrome, dark/light theme, notifications, GA4 |
| `js/editor-tools/*` | Editor.js tool registry and local `code`/`list`/`link` tools |

## 5.2 Backend Structure (`backend/`)

| Layer | Files | Notes |
| :--- | :--- | :--- |
| Project config | `core/settings.py`, `core/urls.py`, `core/views.py`, `core/wsgi.py` | Env parsing, apps, DRF, CORS/CSRF, storage, `/healthz/` |
| Authentication | `apps/users/authentication.py` | `SupabaseJWTAuthentication`; JWKS cached with `lru_cache(maxsize=4)` |
| Permissions | `apps/articles/permissions.py`, `views.py` | `AdminWriteOrReadAnyMixin`, `IsAuthorOrReadOnly`, `IsArticleAuthorOrSuperuser` |
| Content services | `apps/articles/media.py`, `image_processing.py`, `storage.py`, `pdf.py` | Upload → Pillow optimisation → WebP storage; ReportLab PDF |
| AI services | `apps/chatbot/ingestion.py`, `indexing.py`, `rag_chat.py`, `llm.py`, `apps/articles/quiz_ai.py` | Chunking, Pinecone, Gemini prompt/stream, structured quiz drafts |
| Payments | `apps/payments/access.py`, `gateway.py`, `views.py` | One access rule; Razorpay order/verify/HMAC; webhook transitions |
| Migrations | 12 in `articles`, 4 in `users`, 2 in `payments`, 1 in `chatbot` | Schema history matches the documented models |
| Commands | `seed`, `seed_engagement`, `generate_quiz`, `recompute_reaction_counts`, `rewrite_image_urls`, `ingest_articles`, `check_llm` | Idempotent seed; repair/probe tools |

### 5.2.1 Authentication & authorization flow

1. **Sign-in.** `login.html` calls Supabase's Google OAuth. Supabase returns an **ES256** access token; the browser stores the session and attaches `Authorization: Bearer <token>` through `api.js`.
2. **Verification.** `SupabaseJWTAuthentication.authenticate()` reads `{SUPABASE_URL}/auth/v1/.well-known/jwks.json`, selects the signing key, and decodes with `algorithms=["ES256"]`, `audience="authenticated"`, `issuer="{SUPABASE_URL}/auth/v1"`. Verified claims are stored on `request.supabase_claims` (used for `session_id`).
3. **Local user resolution.** The user is found by `supabase_uid` (`sub`); otherwise an existing row with the same email is linked; otherwise a row is created with a generated username. `email` matching is case-insensitive. The email in `DJANGO_SUPERUSER_EMAIL` is promoted to `is_staff` + `is_superuser` on sign-in.
4. **Every-request checks.** A banned user (`is_banned`) or disabled account (`is_active=False`) is refused with `401`, so a token issued before a ban stops working on the next call.
5. **Object permissions.**
   - `AdminWriteOrReadAnyMixin`: `ADMIN_ACTIONS` → `IsAdminUser`; on `ArticleViewSet` also `IsAuthorOrReadOnly` (author or superuser; unowned articles writable).
   - `AUTHENTICATED_ACTIONS = ("react",)` → `IsAuthenticated`.
   - `REVIEW_ACTIONS` (`quiz_review`, `quiz_review_question`) → `IsAdminUser` + `IsArticleAuthorOrSuperuser`.
   - Everything else gets `AllowAny`; the paid actions enforce `can_read_article` explicitly.
6. **Paid access.** `can_read_article(user, article)` returns true for a free article, staff, or a `Purchase(status="paid")` for that user/article. `ArticleDetailSerializer.to_representation` withholds `content`, `code_snippets`, `video_url` and `quiz_question_count` when access is false and sends `has_access: false`.
7. **Sessions.** `POST /api/auth/session/` creates a `UserSession` from the token's `session_id` and refreshes `last_seen_at`; logging out stamps `logged_out_at` before Supabase clears the token. “Active” is freshness-based, not a flag.

### 5.2.2 Payment implementation notes

- Checkout accepts **only a slug**; the amount is derived from `Article.price × 100` in paise.
- A `Purchase` is created **before** the provider order, so the row that may settle exists first.
- Already-owned readers and staff receive `already_owned` without an order.
- Provider failures close the attempt as `failed` (no order id, so it can never settle) and return `502`.
- `/api/payments/verify/` checks the HMAC over `order_id|payment_id` and, when Razorpay answers, confirms order id, amount and `captured`.
- `/api/payments/webhook/razorpay/` has `authentication_classes = []`, reads the raw `request.body`, verifies `X-Razorpay-Signature`, records `X-Razorpay-Event-Id` in `PaymentEvent` before applying it, and returns `500` on apply failure so the provider retries.
- `refund.created` is ignored; `refund.processed` revokes. `refunded` is terminal.

## 5.3 REST API Catalogue

Base: `/api/`. Authentication column: **Public** = no token needed; **Auth** = bearer token; **Admin** = staff; **Reader+access** = signed in and `can_read_article`; **Webhook** = HMAC over raw body.

All list endpoints use DRF page-number pagination (`PAGE_SIZE = 20`).

### Operational (`core/urls.py`)

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET`, `HEAD` | `/healthz/` | Public | `GET` runs `SELECT 1`; `200 {"status":"ok"}` or `503 {"status":"degraded"}`. `HEAD` skips the query. Outside `/api/`, `never_cache` |
| `GET` | `/api/schema/` | Public | OpenAPI 3 schema |
| `GET` | `/api/docs/` | Public | Swagger UI |
| `GET` | `/api/redoc/` | Public | ReDoc |
| — | `/admin/` | Session | Django admin (repair hatch) |

### Users, sessions, moderation (`apps/users/urls.py`)

| Method | Path | Auth | Request → Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/me/` | Auth | → `{id, email, username, display_name, avatar_url, is_admin}` |
| `PATCH` | `/api/me/` | Auth | `{username?, display_name?, avatar_url?}` → same shape; `email`/`is_admin` read-only |
| `POST` | `/api/auth/session/` | Auth | `{session_key?}` → `{session_key, created, logged_in_at, last_seen_at, logged_out_at}` |
| `POST` | `/api/auth/session/logout/` | Auth | `{session_key?}` → `{session_key, ended, logged_out_at}` |
| `GET` | `/api/auth/sessions/` | Admin | `?status=active\|ended`, `?search=` → paginated sessions |
| `GET` | `/api/auth/sessions/summary/` | Admin | → `{active, logins_today, total, active_window_minutes}` |
| `GET` | `/api/auth/users/` | Admin | `?status=active\|banned`, `?search=` → paginated accounts |
| `GET` | `/api/auth/users/summary/` | Admin | → `{total, banned, admins}` |
| `POST` | `/api/auth/users/{pk}/ban/` | Admin | `{reason?}` → `{id, is_banned, banned_at, ban_reason, ended_sessions}`; refuses self/staff |
| `POST` | `/api/auth/users/{pk}/unban/` | Admin | → same shape; idempotent |

### Articles, taxonomy, quizzes, media (`apps/articles/urls.py`)

| Method | Path | Auth | Purpose / query |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/categories/` | Public | List categories |
| `POST`/`PUT`/`PATCH`/`DELETE` | `/api/categories/{id}/` | Admin | Manage; `DELETE` with tags → `409` |
| `GET` | `/api/tags/` | Public | `?category__slug=`, `?category=`; reads nest `category` |
| `POST`/`PUT`/`PATCH`/`DELETE` | `/api/tags/{id}/` | Admin | Writes pass `category_id` |
| `GET` | `/api/articles/` | Public | `?search=`, `?category__slug=`, `?tags__slug=`, `?is_featured=`, `?is_published=`, `?ordering=created_at\|title\|view_count` (prefix `-`), `?page=`; staff `?mine=true` |
| `GET` | `/api/articles/{slug}/` | Public | Detail; numeric id also resolves (legacy). Paid body withheld without access |
| `POST` | `/api/articles/` | Admin | Write shape: `title`, `slug?`, `excerpt`, `featured_image`, `video_url`, `content` (Editor.js), `category`, `tags[]`, `code_snippets[]`, `is_paid`, `price`, `is_published`, `is_featured`; non-superuser cannot pass `author` |
| `PATCH`/`PUT`/`DELETE` | `/api/articles/{slug}/` | Admin (author) | Same shape; author-scoped |
| `GET` | `/api/articles/slug-check/` | Admin | `?title=`, `?slug=`, `?exclude=` → `{candidate, slug, available, taken_by}` |
| `POST` | `/api/articles/{slug}/view/` | Public | → `{view_count}`; staff and locked pages are acknowledged without incrementing |
| `POST` | `/api/articles/{slug}/react/` | Auth | `{value: "like"\|"dislike"\|"none"}` → `{value, like_count, dislike_count}` |
| `GET` | `/api/articles/{slug}/pdf/` | Reader+access | PDF bytes; free article → `404`; unpaid paid article → `402`; missing ReportLab → `503` |
| `GET` | `/api/articles/{slug}/quiz/` | Reader+access | → `{questions:[{id, prompt, options:[{id,text}], difficulty}], total}` (≤5, shuffled) |
| `POST` | `/api/articles/{slug}/quiz/submit/` | Reader+access | `{answers:[{question_id, option_id}]}` → `{score, total, percent, results[]}` |
| `POST` | `/api/articles/{slug}/quiz/generate/` | Admin (author) | `{count?, replace?, activate?}` → `201 {created, rejected, active_count, questions[]}`; failures `502` |
| `GET` | `/api/articles/{slug}/quiz/review/` | Admin (author) | → `{questions[] (answer keys), total, active_count}` |
| `PATCH`/`DELETE` | `/api/articles/{slug}/quiz/review/{question_id}/` | Admin (author) | Edit (validated with `full_clean`) or delete one question |
| `POST` | `/api/articles/{slug}/reindex/` | Admin (author) | → `{status:"indexed", slug, chunks}`; draft → `409`; unconfigured RAG → `503` |
| `POST` | `/api/uploads/images/` | Admin | multipart `file` → `201 {url, name, size, original_size, width, height, animated}`; SVG → `415` |

### Assistant (`apps/chatbot/urls.py`)

| Method | Path | Auth | Request → Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/articles/{slug}/ask/` | Auth + access | `{question}` → `{id, article, article_title, created_at, messages[]}`; unpaid `402`; throttled `429`; provider down `503` |
| `POST` | `/api/articles/{slug}/ask/stream/` | Auth + access | SSE frames: `{"type":"delta","text":…}`, `{"type":"done","conversation":…}`, `{"type":"error","detail":…,"code":…}` |
| `GET` | `/api/articles/{slug}/conversation/` | Auth + access | → same conversation shape; no thread returns `messages: []` |

Throttles: `ChatBurstThrottle` (`CHAT_THROTTLE_RATE`, default `20/min`) and `ChatDailyThrottle` (`CHAT_THROTTLE_DAILY_RATE`, default `200/day`), shared by both ask routes.

### Payments (`apps/payments/urls.py`)

| Method | Path | Auth | Request → Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/payments/checkout/` | Auth | `{slug}` → `201 {purchase_id, slug, key_id, order_id, amount, currency, name, description, prefill}`; already owned → `{already_owned:true, slug}`; free → `400`; not configured → `503` |
| `POST` | `/api/payments/verify/` | Auth | `{razorpay_order_id, razorpay_payment_id, razorpay_signature}` → `{status:"paid", slug, purchase_id, has_access:true}`, `202 {status:"pending"}`, or `400`/`404`/`409`/`503` |
| `GET` | `/api/payments/my-purchases/` | Auth | → list of owned, published paid articles (one row per article) |
| `POST` | `/api/payments/webhook/razorpay/` | Webhook | Raw Razorpay JSON → `{"status":"ok"\|"ignored"\|"duplicate"}`; bad signature `400`; secret missing `503`; apply failure `500` |
| `GET` | `/api/payments/purchases/` | Admin | `?status=paid\|failed\|refunded`, `?search=`; excludes `created` |
| `GET` | `/api/payments/purchases/summary/` | Admin | → `{total, paid, paid_amount_paise, refunded, refunded_amount_paise, failed}` |

### Response shapes

**Article list item (fields):** `id, title, slug, excerpt, featured_image, video_url, category{id,name,slug}, tags[], author_name, reading_time, like_count, dislike_count, view_count, is_paid, price, is_published, is_featured, created_at, updated_at`. The list deliberately omits `content`.

**Article detail adds:** `content` (Editor.js object), `code_snippets[]`, `my_reaction`, `quiz_question_count`, `has_access`.

**Quiz grading result:** `{score, total, percent, results:[{question_id, chosen_option_id, correct_option_id, is_correct, explanation}]}`.

**Standard error shape:** DRF field errors, e.g. `{"slug": ["A slug or a title is required."]}`; single-message errors use `{"detail": "…"}`. Common statuses: `400` validation, `401` missing/invalid/banned token, `402` paid content not owned, `403` not staff/not author, `404` missing or unpublished, `409` state conflict (category tags, draft reindex, refunded verify), `413` image too large, `415` unsupported image, `429` chat throttle, `502`/`503` provider failure/not configured.

## 5.4 Key File Reference

| Concern | File |
| :--- | :--- |
| Settings, env, storage, DRF | `backend/core/settings.py` |
| Root routing | `backend/core/urls.py` |
| Health probe | `backend/core/views.py` |
| JWT auth / user provisioning | `backend/apps/users/authentication.py` |
| User/session models & bans | `backend/apps/users/models.py` |
| Session and moderation views | `backend/apps/users/views.py` |
| Article/taxonomy/quiz views & permissions | `backend/apps/articles/views.py`, `permissions.py` |
| Serializer shapes / paid withholding | `backend/apps/articles/serializers.py` |
| Editor.js block allow-list | `backend/apps/articles/models.py` (`SUPPORTED_BLOCK_TYPES`) |
| Image upload & optimisation | `backend/apps/articles/media.py`, `image_processing.py`, `storage.py` |
| PDF generation | `backend/apps/articles/pdf.py` |
| AI quiz generation | `backend/apps/articles/quiz_ai.py` |
| RAG ingestion / chat / indexing | `backend/apps/chatbot/ingestion.py`, `rag_chat.py`, `indexing.py`, `llm.py` |
| Chat throttles | `backend/apps/chatbot/throttling.py` |
| Paywall rule | `backend/apps/payments/access.py` |
| Payments & webhook | `backend/apps/payments/views.py`, `gateway.py` |
| Frontend HTTP client | `frontend/js/api.js` |
| Renderer / XSS boundary | `frontend/js/renderer.js` |
| Reader page logic | `frontend/js/article.js`, `quiz.js`, `chat.js`, `payments.js`, `download.js` |
| Admin panel | `frontend/js/admin.js`, `frontend/admin.html` |
