# Chapter 6: Testing · Chapter 7: Deployment & Results · Chapter 8: Conclusion

Verification is split between a **Django test suite** (the only automated backend gate), six **dependency-free Node scripts** that pin frontend invariants, and a **manual checklist** for the things neither can see (a rendered page, a real checkout sheet, a provider outage).

---

# Chapter 6 — Testing

## 6.1 Test Objectives

| # | Objective | How it is checked |
| :--- | :--- | :--- |
| T1 | Every documented route answers with the documented status | `APITestCase` per route |
| T2 | Authorization cannot be inferred by the client | tests assert `403`/`402` for staff, author, buyer and anonymous callers separately |
| T3 | Money moves exactly once | checkout/verify/webhook tests, including replayed events |
| T4 | Denormalised counters cannot drift silently | reaction manager + `recompute_reaction_counts` tests |
| T5 | A provider outage is a real `5xx`, not a silent success | `502`/`503` tests on chat, quiz generation, payments |
| T6 | The browser cannot be made to execute stored or generated text | renderer/XSS tests, `.check-chat-markup.mjs`, `.check-video-embed.mjs` |
| T7 | A page cannot ship a class no stylesheet on that page defines | `.check-assets.mjs` |
| T8 | The process is only "healthy" when PostgreSQL answers | `core.tests.HealthCheckTests` |

## 6.2 Test Layers

| Layer | Tooling | Location | Count |
| :--- | :--- | :--- | :--- |
| Backend unit + API | `django.test.TestCase` / `APITestCase` (no pytest) | `backend/apps/*/tests.py`, `test_*.py`, `backend/core/tests.py` | **524 test methods** |
| Backend coverage gate | `coverage.py` with `.coveragerc` (`fail_under = 100`) | `backend/.coveragerc` | — |
| Frontend invariants | plain Node ESM scripts, zero dependencies | `.check-*.mjs` at the repo root (6 files) | 6 gates |
| Manual acceptance | browser | checklist in §6.8 | — |

There is **no** frontend test runner, no linter config, and no pre-commit hook in the repository. The Node scripts are the frontend's entire automated surface.

## 6.3 Backend Test Inventory

Counts are `def test_*` methods per file, as they exist in the repo.

| App | File | Test classes | Methods | What it pins |
| :--- | :--- | :--- | :--- | :--- |
| articles | `tests.py` | `ArticleAPITests`, `SeedAuthorTests`, `TagCategoryTests`, `ArticleReactionTests`, `ArticleViewCountTests`, `ArticleVideoTests`, `SlugCheckTests` | 94 | CRUD, draft visibility, author scoping, taxonomy `PROTECT`, reactions, view counting, `slug-check` |
| articles | `test_coverage.py` | `ModelStringTests`, `PermissionTests`, `AdminCoverageTests`, `ImageProcessingCoverageTests`, `MediaCoverageTests`, `SerializerCoverageTests`, `PdfCoverageTests`, `ViewsCoverageTests`, `QuizAiCoverageTests`, `GenerateQuizCommandCoverageTests`, `SeedCommandCoverageTests`, `SeedEngagementCoverageTests`, `RewriteImageUrlsCoverageTests`, `StorageCoverageTests` | 53 | the uncovered branches that the 100 % gate demands: `__str__`, admin registrations, storage errors, management commands |
| articles | `test_engagement.py` | `SeedEngagementCommandTests` | 6 | `seed_engagement` idempotency |
| articles | `test_media.py` | `ImageOptimisationTests`, `ImageUploadTests`, `PublicUrlTests`, `RewriteImageUrlsTests`, `ProviderCeilingTests`, `CloudinaryPublicIdTests`, `CloudinarySaveErrorTests` | 38 | Pillow pipeline, 10 MB/20 MB ceilings, Cloudinary public ids, `rewrite_image_urls` |
| articles | `test_paid.py` | `PaidArticleAPITests` | 21 | the whole paywall matrix (teaser, purchase, refund, staff, quiz, assistant, view count) |
| articles | `test_pdf.py` | `ArticlePdfTests`, `ArticlePdfRenderingTests` | 18 | `402`/`404`/`503`, filename, `no-store`, Latin-1 normalisation, code wrapping |
| articles | `test_quiz.py` | `QuizAPITests`, `QuizReviewAPITests`, `QuizQuestionModelTests`, `SeedQuizTests` | 37 | answer key never leaks, ≤5 shuffled, grading rules, review scoping |
| articles | `test_quiz_ai.py` | `QuizGenerationServiceTests`, `DraftQuestionsTests`, `QuizGenerationEndpointTests`, `GenerateQuizCommandTests` | 26 | deterministic validation of AI drafts; no provider is ever called (patched) |
| chatbot | `tests.py` | `ChatTests`, `StreamingChatTests`, `ChatThrottleTests`, `AnswerQuestionTests`, `AssistantModelTests`, `ContentToTextTests`, `PurgeNamespaceTests` | 34 | conversation isolation, SSE shape, throttle scopes, tutor prompt |
| chatbot | `test_coverage.py` | `CheckLLMGenerationTests`, `RagChatCoverageTests`, `IndexingCoverageTests`, `IngestionCoverageTests`, `LLMCoverageTests`, `ChatbotViewCoverageTests`, `IngestArticlesCommandTests` | 52 | worker failure paths, `check_llm` probe, ingestion edge cases |
| chatbot | `test_indexing.py` | `ReindexSignalTests`, `IndexSyncTests`, `EnqueueGuardTests`, `RemoveArticleVectorsTests` | 21 | signals queue only on content change; drafts never indexed; unpublish deletes vectors |
| payments | `tests.py` | `CanReadArticleTests`, `MyPurchasesViewTests`, `PurchaseLogViewTests` | 16 | the single access rule, owned-lessons list, admin log filters |
| payments | `test_checkout.py` | `CheckoutTests`, `VerifyTests`, `WebhookTests` | 31 | amount derived server-side, double-charge refusal, HMAC, replay, refund revokes |
| payments | `test_coverage.py` | `GatewayCoverageTests`, `PaymentsViewCoverageTests`, `PurchaseModelCoverageTests` | 24 | gateway signatures, state-transition matrix |
| users | `tests.py` | `SupabaseAuthenticationTests`, `MeViewTests`, `LoginSessionTests`, `UserBanTests` | 27 | JWKS verification, profile writes, heartbeat/logout semantics, ban/unban |
| users | `test_coverage.py` | `AuthenticationCoverageTests`, `UserViewCoverageTests` | 19 | malformed tokens, missing claims, summary endpoints |
| core | `tests.py` | `HealthCheckTests`, `WsgiEntrypointTests` | 7 | `/healthz/` degraded answer, `never_cache`, GET/HEAD only |
| | | **total** | **524** | |

## 6.4 Sample Test Cases

Real method names, quoted from the suite. `A`/`B`/`C` are this report's summary of arrange/act/assert.

| # | Test | Class · file | A → B → C |
| :--- | :--- | :--- | :--- |
| 1 | `test_public_users_only_see_published_articles` | `ArticleAPITests` · `articles/tests.py` | published + draft rows exist → anonymous `GET /api/articles/` → only the published slug is returned |
| 2 | `test_staff_cannot_see_or_edit_another_authors_article` | `ArticleAPITests` · `articles/tests.py` | two staff authors → author B `PATCH`es A's article → `403` |
| 3 | `test_article_detail_lookup_by_slug_and_id_fallback` | `ArticleAPITests` · `articles/tests.py` | one article → `GET` by slug, then by numeric id → both `200`, same row |
| 4 | `test_quiz_is_public_and_never_exposes_the_answer_key` | `QuizAPITests` · `articles/test_quiz.py` | active questions → anonymous `GET .../quiz/` → no `correct_option`/`explanation` in any question |
| 5 | `test_quiz_returns_a_random_subset_of_at_most_five` | `QuizAPITests` · `articles/test_quiz.py` | 8 active questions → `GET .../quiz/` → exactly 5 returned |
| 6 | `test_submit_rejects_a_question_answered_twice` | `QuizAPITests` · `articles/test_quiz.py` | duplicate `question_id` in `answers` → `POST .../quiz/submit/` → `400` |
| 7 | `test_anonymous_reader_gets_the_teaser_without_the_body` | `PaidArticleAPITests` · `articles/test_paid.py` | paid, published article → anonymous `GET` detail → `has_access:false`, `content` blanked, excerpt present |
| 8 | `test_a_refunded_purchase_relocks_the_body` | `PaidArticleAPITests` · `articles/test_paid.py` | paid `Purchase` then `mark_refunded()` → buyer `GET` detail → locked again |
| 9 | `test_a_locked_page_view_is_not_counted` | `PaidArticleAPITests` · `articles/test_paid.py` | unpaid reader `POST .../view/` → `view_count` unchanged |
| 10 | `test_valid_token_creates_and_updates_user` | `SupabaseAuthenticationTests` · `users/tests.py` | signed JWT with unknown `sub` → `GET /api/me/` → user created; second call updates, does not duplicate |
| 11 | `test_existing_email_without_uid_is_linked_not_duplicated` | `SupabaseAuthenticationTests` · `users/tests.py` | legacy row with email, no `supabase_uid` → token with same email → row is linked, not cloned |
| 12 | `test_logout_closes_the_session_and_a_late_ping_cannot_reopen_it` | `LoginSessionTests` · `users/tests.py` | heartbeat → logout → heartbeat again → `logged_out_at` stays set |
| 13 | `test_silent_sessions_age_out_of_the_active_window` | `LoginSessionTests` · `users/tests.py` | `last_seen_at` moved past the window → admin summary → session no longer "active" |
| 14 | `test_checkout_states_the_amount_itself` | `CheckoutTests` · `payments/test_checkout.py` | article priced 499 → `POST /api/payments/checkout/` → provider told `49900` paise |
| 15 | `test_a_client_supplied_amount_is_ignored` | `CheckoutTests` · `payments/test_checkout.py` | body carries `amount: 1` → order amount still `Article.price × 100` |
| 16 | `test_a_buyer_is_not_charged_twice` | `CheckoutTests` · `payments/test_checkout.py` | existing `paid` purchase → checkout → `already_owned`, no new order |
| 17 | `test_a_bad_signature_unlocks_nothing` | `VerifyTests` · `payments/test_checkout.py` | wrong HMAC → `verify` → `400`, purchase still unpaid |
| 18 | `test_a_verified_payment_unlocks_the_article` | `VerifyTests` · `payments/test_checkout.py` | correct HMAC + captured payment → `200`, `has_access:true` |
| 19 | `test_the_reply_arrives_in_pieces_and_is_stored_whole` | `StreamingChatTests` · `chatbot/tests.py` | ask stream → several `delta` frames then `done` → one complete assistant `Message` row |
| 20 | `test_a_provider_outage_is_a_503_not_a_cheerful_200` | `StreamingChatTests` · `chatbot/tests.py` | LLM raises before the first chunk → `503 chat_unavailable`, not a `200` stream |
| 21 | `test_chat_stores_messages_and_isolated` | `ChatTests` · `chatbot/tests.py` | two readers ask on one article → each conversation contains only its own messages |
| 22 | `test_an_unreachable_database_is_a_degraded_answer` | `HealthCheckTests` · `core/tests.py` | `SELECT 1` raises → `GET /healthz/` → `503 {"status":"degraded"}` |
| 23 | `test_the_answer_is_never_cached` | `HealthCheckTests` · `core/tests.py` | any `/healthz/` response → `Cache-Control` carries no-store/no-cache |
| 24 | `the guard throws instead of allowing a lossy save` | `.check-editor-tools.mjs` (assertion label) | document with an unsupported block → save guard → throws and names the type |

### 6.4.1 Requirement-to-Test Traceability

Each functional requirement from Chapter 3, and the test evidence that would fail if it regressed. Two rows are honest about having no automated coverage.

| Requirement | Test evidence | Automated |
| :--- | :--- | :--- |
| FR1 Sign-in & user provisioning | `SupabaseAuthenticationTests` (valid token, email linking, identity collision, bad token) | yes |
| FR2 Profile read/update | `MeViewTests` (`is_admin` from the server flag, a client cannot grant itself admin) | yes |
| FR3 Login sessions & log | `LoginSessionTests` (recorded once, refreshes, logout, key collision, ageing out) | yes |
| FR4 Ban / unban | `UserBanTests` | yes |
| FR5 Browse, search, filter, order | `ArticleAPITests` (draft visibility, author scoping, `mine`, slug/id lookup) | yes |
| FR6 Safe rendering incl. video | `renderer.js` + `.check-video-embed.mjs` + `.check-chat-markup.mjs` | yes (frontend) |
| FR7 View counting | `ArticleViewCountTests`, `PaidArticleAPITests` (`test_a_locked_page_view_is_not_counted`) | yes |
| FR8 Reactions | `ArticleReactionTests` | yes |
| FR9 Stateless quiz | `QuizAPITests` (key never leaks, ≤5 shuffled, duplicate/foreign answer rejected) | yes |
| FR10 AI quiz drafting & review | `QuizGenerationEndpointTests`, `QuizReviewAPITests`, `QuizGenerationServiceTests` | yes |
| FR11 Assistant, whole and streamed | `ChatTests`, `StreamingChatTests`, `ChatThrottleTests` | yes |
| FR12 Checkout & unlock | `CheckoutTests`, `VerifyTests` | yes |
| FR13 Webhook settlement | `WebhookTests` (capture, failure, refund, replay, bad signature) | yes |
| FR14 Paid PDF | `ArticlePdfTests`, `ArticlePdfRenderingTests` | yes |
| FR15 Admin panel | — | **no** — manual checklist M10–M13 |
| FR16 Continue-reading rail | — | **no** — manual checklist M1 |

The two gaps are the reason §6.8 exists: the admin panel is `admin.js` DOM work with no runner, and the reading rail is `localStorage` state that only a browser can exercise.

## 6.5 How to Run the Backend Suite

```bash
# From the repo root, with the venv active
python backend/manage.py test apps.articles apps.users apps.chatbot apps.payments core.tests
```

Three details that decide whether that command means anything:

1. **Bare `python backend/manage.py test` from the root finds 0 tests** and reports success. The app labels must be passed explicitly.
2. **When `TEST_DATABASE_URL` is unset, the test database is SQLite `:memory:`** (`core/settings.py`). Nothing hangs waiting for PostgreSQL; production and Docker still use PostgreSQL 16.
3. **Tests that spend the chat throttle must call `cache.clear()` in `setUp`.** The counters live in the cache, which the per-test transaction rollback does not clear, while primary keys restart.

`RAG_AUTO_INDEX` defaults to `not TESTING`, so the suite never queues a background index job unless a test deliberately patches it.

### Coverage

`backend/.coveragerc` sets `source = apps, core`, omits `*/test_*.py`, `*/tests.py` and `*/migrations/*`, and declares `fail_under = 100`. The `test_coverage.py` files exist specifically to satisfy that ceiling — they are the tests that reach `__str__` methods, admin registrations and management-command error branches.

```bash
coverage run backend/manage.py test apps.articles apps.users apps.chatbot apps.payments core.tests
coverage report
```

## 6.6 Frontend Invariant Checks

Six scripts, no `package.json`, no network, exit code is the result:

| Script | Pins |
| :--- | :--- |
| `.check-imports.mjs` | every imported name is exported, and no module binds the same name twice (a duplicate import is a `SyntaxError` that kills the whole page) |
| `.check-assets.mjs` | every statically-declared class has a CSS rule; every local asset named by a page or module exists; **and** every class a page can render is defined by a stylesheet that page loads |
| `.check-video-embed.mjs` | the video allow-list and the id-derivation rule (`ok`/`link`/`nothing` for 22 inputs) |
| `.check-chat-markup.mjs` | the assistant's markdown subset renders, and a reply can never inject markup |
| `.check-contrast.mjs` | 19 colour pairs × 2 themes meet 4.5:1 |
| `.check-editor-tools.mjs` | the editor registry matches `SUPPORTED_BLOCK_TYPES`, and a save cannot silently drop a block |

```bash
node .check-imports.mjs && node .check-assets.mjs && node .check-video-embed.mjs \
  && node .check-chat-markup.mjs && node .check-contrast.mjs && node .check-editor-tools.mjs
```

## 6.7 Observed Results

### 6.7.1 Frontend checks

| Script | Result | Output |
| :--- | :--- | :--- |
| `.check-imports.mjs` | **pass** (exit 0) | `All imports resolve.` |
| `.check-video-embed.mjs` | **pass** (exit 0) | `Video embed: all checks passed.` |
| `.check-chat-markup.mjs` | **pass** (exit 0) | `Assistant markup: all checks passed.` |
| `.check-contrast.mjs` | **pass** (exit 0) | `Contrast check complete — every pair meets its minimum.` Light range 4.55:1–16.49:1, dark 5.31:1–16.49:1 |
| `.check-editor-tools.mjs` | **pass** (exit 0) | `Editor tool registry: all checks passed.` |
| `.check-assets.mjs` | **fail** (exit 1) | `NO CSS .skeleton-title ← frontend/js/categories.js`<br>`NO CSS .card-likes ← frontend/js/renderer.js`<br>`UNSTYLED CLASS categories.html .skeleton-title` |

The asset failure is a **real, open defect in the repository**, not a documentation gap: `categories.js:74` renders `<div class="skeleton skeleton-title">` and `renderer.js:606` renders `<span class="card-likes">`, and neither selector exists in any file under `frontend/css/`. The former is only reached on `categories.html`, which is why it is reported twice — once globally and once per-page. Consequences: `categories.html`'s loading placeholder inherits the base `.skeleton` height instead of a title-sized one, and a card's like tally renders unstyled beside the read link.

### 6.7.2 Backend suite

Run with the venv interpreter from the repo root:

```bash
.venv\Scripts\python.exe backend\manage.py test apps.articles apps.users apps.chatbot apps.payments core.tests --verbosity 1
```

Environment note: `razorpay` and `reportlab` were absent from the local venv; both are declared in `requirements.txt` and were installed (`razorpay==2.0.1`, `reportlab==5.1.0`) before the run. On a clean machine `pip install -r requirements.txt` covers this.

Observed result:

```text
Found 524 test(s).
System check identified no issues (0 silenced).
..................................................................................
----------------------------------------------------------------------
Ran 524 tests in 572.134s

OK
```

| Metric | Value |
| :--- | :--- |
| Tests discovered | 524 |
| Tests run | 524 |
| Time | 572.134 s (≈ 9 min 32 s) |
| Result | `OK` (0 failures, 0 errors) |
| Database | SQLite `file:memorydb_default?mode=memory&cache=shared` |
| System check | no issues |

Two notes on the output, so a reader does not mistake them for failures:

- **The tracebacks are expected.** The suite deliberately drives failure paths, so `ValueError: boom`, `RuntimeError: no threads`, `Rejected payment signature…` and `Unexpected RAG chat failure…` are captured log output from tests that assert the resulting `5xx`. `OK` is the verdict.
- **A PowerShell wrapper can still report exit code 1.** `2>&1 | Tee-Object` turns Django's stderr writes into `NativeCommandError` records, so the shell's `$LASTEXITCODE` is not the test result. Run without redirection when the exit code is the gate.

A missing `razorpay` package makes discovery announce `Found 402 test(s)` instead — an import failure at discovery time silently drops that module's 71 payment tests. Treat any count other than 524 as a broken environment, not a smaller suite.

One benign warning appeared: `Model 'gemini-3.5-flash-lite' uses fixed sampling defaults; the sampling parameter(s) temperature will be ignored.` It comes from a patched test constructing the client; it says nothing about the model's availability, which only `manage.py check_llm` can confirm.

### 6.7.3 Tests that do not call a provider

Every AI, payment-gateway, storage and mail-adjacent path is patched. `test_quiz_ai.py` patches `draft_questions`/`build_llm`; `test_checkout.py` patches the Razorpay client; `test_indexing.py` patches the Pinecone calls. This is why the suite runs offline and why a green run says nothing about whether `GEMINI_MODEL` is still a live model id — that is `manage.py check_llm`'s job.

## 6.8 Manual Acceptance Checklist

Automated tests cannot see a layout, hear a screen reader, or complete a real card payment. These are the checks performed by hand against the running stack:

| # | Scenario | Expected |
| :--- | :--- | :--- |
| M1 | Home page, first visit | hero, "Recently published" and "Explore by subject" render; "Continue reading" stays hidden until an article has been read |
| M2 | Library filters | search + category + tag narrow the grid, chips appear, page count updates, clearing a chip restores results |
| M3 | Reader page | progress bar tracks scroll, TOC lists headings, font-size control persists, code blocks are highlighted |
| M4 | Video article | a YouTube link renders a player; a non-allow-listed link renders a link card |
| M5 | Quiz dialog | one question at a time, Next disabled until answered, Previous preserves answers, score appears only after the last step |
| M6 | Assistant drawer | tokens stream in, page behind does not scroll, Send stays above the mobile URL bar, closing mid-reply stores no half-answer |
| M7 | Paywall | unpaid reader sees excerpt + Buy only; after payment the same URL shows the body, quiz, assistant and PDF button |
| M8 | Checkout | Razorpay sheet opens with the stored price and a prefilled contact on the second purchase |
| M9 | PDF | downloads with the slug-derived filename; opening it shows headings, code, and image captions |
| M10 | Admin editor | save refused with a blank title or empty body; image upload returns a WebP URL; quiz review edits one card without discarding others |
| M11 | Admin logins | an active browser appears, closing the tab lets it age out after the window |
| M12 | Ban | banning a reader while they hold a token makes their next request `401`; the login log stops listing them as online |
| M13 | Dark mode | text on accent/error surfaces remains legible; the wordmark is inverted, not a white slab |
| M14 | `/healthz/` | `{"status":"ok"}`; stopping PostgreSQL turns it into `503` |

---

# Chapter 7 — Deployment, Release & Discussion

## 7.1 Environments

| Environment | Backend | Database | Frontend | Images |
| :--- | :--- | :--- | :--- | :--- |
| Local dev | `runserver` (`DEBUG=True`) | local PostgreSQL, or SQLite for tests | `python -m http.server` on `frontend/` | `backend/media/` (`USE_REMOTE_STORAGE=False`) |
| Docker dev | `docker compose up` → `runserver` + autoreload + seeding | `postgres:16-alpine` | nginx `:3000` | local volume |
| Docker prod-shaped | `docker compose -f docker-compose.yml up` → Gunicorn | `postgres:16-alpine` | nginx | local volume or Cloudinary |
| Render + Vercel | Gunicorn via `Procfile` | managed PostgreSQL (`DATABASE_URL`) | Vercel static | Cloudinary (`USE_REMOTE_STORAGE=True`) |

A bare `docker compose up` is the **development** stack: `docker-compose.override.yml` is merged automatically.

## 7.2 Render Build Pipeline (`build.sh`)

| Step | Command | Why it is there |
| :--- | :--- | :--- |
| 1 | `pip install --upgrade pip` | deterministic resolver |
| 2 | Python `< 3.14` assertion | `langchain-pinecone==0.2.13` caps the interpreter; without the check the build dies inside pip with an unhelpful message |
| 3 | `pip install -r requirements.txt` | direct dependencies only; pip resolves the rest |
| 4 | `collectstatic --noinput` | builds the WhiteNoise manifest |
| 5 | `migrate --noinput` | schema |
| 6 | `RAG_AUTO_INDEX=False manage.py seed` | idempotent sample content, without queuing a job that would die with the build process |
| 7 | `manage.py ingest_articles` (conditional) | only when all three RAG vars are set; a provider outage prints a warning instead of failing the deploy |
| 8 | `createsuperuser --noinput` (conditional) | only when all three `DJANGO_SUPERUSER_*` vars are present; "already exists" is tolerated |

Runtime: `Procfile` → `gunicorn core.wsgi:application --chdir backend --bind 0.0.0.0:${PORT:-8000}`.

`.python-version` pins **3.12**. The `Dockerfile` builds on `python:3.12-slim` for the same reason and passes a throwaway `DATABASE_URL` to `collectstatic`, because `settings.py` cannot be imported without one even though nothing connects.

## 7.3 Vercel (frontend)

`frontend/vercel.json` sets `cleanUrls: true` and three cache policies: HTML `max-age=0, must-revalidate` (so a deploy is visible immediately), `/css/**` and `/js/**` `max-age=3600, stale-while-revalidate=86400`, and `favicon.svg` one week.

Because the site is static and the API is cross-origin, `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS` and `CSRF_TRUSTED_ORIGINS` must name the Vercel origin. `API_BASE_URL` in `frontend/js/config.js` resolves to `127.0.0.1:8000` on localhost and to the deployed Render URL otherwise, overridable by `window.CSEHUB_API_BASE_URL`.

## 7.4 Docker

| Service | Image | Role |
| :--- | :--- | :--- |
| `db` | `postgres:16-alpine` | database with a health check |
| `backend` | built from `Dockerfile` | entrypoint migrates, optionally seeds, then execs Gunicorn |
| `frontend` | `nginx:1.27-alpine` | serves `frontend/` on `:3000`; browser calls the API cross-origin on `:8000` |

`docker/docker-entrypoint.sh` migrates but **never seeds** unless `SEED_ON_START=true`. `.dockerignore` excludes `backend/.env`, so secrets enter only through `env_file` or the platform environment. The Dockerfile strips CR from the entrypoint (`sed -i 's/\r$//'`) because the repo is developed on Windows and a CRLF checkout would break the `#!/bin/sh` shebang.

## 7.5 Release Checklist

1. `pip install -r requirements.txt` from a clean venv.
2. `python backend/manage.py test apps.articles apps.users apps.chatbot apps.payments core.tests` → green.
3. `node .check-imports.mjs && … && node .check-editor-tools.mjs` → green.
4. `manage.py check --deploy` with production env.
5. `manage.py makemigrations --check --dry-run` → no pending changes.
6. `collectstatic --noinput` → manifest rebuilt.
7. `manage.py check_llm --model $GEMINI_MODEL` → all four capabilities pass.
8. Register `https://<backend>/api/payments/webhook/razorpay/` in Razorpay for `payment.captured`, `payment.failed`, `refund.processed`.
9. Point an uptime pinger at `/healthz/` every 10–14 minutes (a free Render instance sleeps after 15 idle minutes).
10. Smoke test: home → article → quiz → assistant → checkout (test card) → PDF → admin login log.

## 7.6 Environment Variable Matrix

| Variable | Required | Effect if absent |
| :--- | :--- | :--- |
| `SECRET_KEY` | yes | Django refuses to start |
| `SUPABASE_URL` | yes | every authenticated request is refused (`AuthenticationFailed`) |
| `DATABASE_URL` **or** `DB_*` | yes | `ImproperlyConfigured` at import |
| `DEBUG` | no (default `False`) | — |
| `ALLOWED_HOSTS` | prod | `400` on the deployed hostname |
| `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`, `SECURE_SSL_REDIRECT`, `SESSION_COOKIE_SECURE`, `CSRF_COOKIE_SECURE` | prod | browser blocks the API; secure cookies require HTTPS (compose opts out for plain HTTP) |
| `SESSION_ACTIVE_WINDOW_MINUTES` | no (30) | — |
| `USE_REMOTE_STORAGE` + `CLOUDINARY_*` | prod | local disk; uploads vanish on redeploy |
| `IMAGE_MAX_DIMENSION`, `IMAGE_WEBP_QUALITY`, `IMAGE_WEBP_METHOD`, `IMAGE_MIN_SAVINGS_RATIO` | no | documented defaults |
| `PINECONE_API_KEY`, `PINECONE_INDEX_NAME`, `GEMINI_API_KEY` | for chat | assistant and reindex answer `503`; the rest of the site works |
| `GEMINI_MODEL`, `GEMINI_CHAT_MODEL`, `GEMINI_QUIZ_MODEL` | no | default `gemini-3.5-flash-lite` |
| `GEMINI_CHAT_SYSTEM_INSTRUCTION` | no (True) | set `False` for a model that rejects a system message |
| `RAG_AUTO_INDEX` | no (on outside tests) | publishing no longer re-indexes; use `ingest_articles` |
| `CHAT_THROTTLE_RATE`, `CHAT_THROTTLE_DAILY_RATE` | no | `20/min`, `200/day` |
| `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET` | for paid content | checkout `503`, paid articles stay locked |
| `RAZORPAY_WEBHOOK_SECRET` | for webhooks | webhook `503`; a browser-verified payment still unlocks |
| `DJANGO_SUPERUSER_EMAIL`, `DJANGO_SUPERUSER_USERNAME`, `DJANGO_SUPERUSER_PASSWORD` | optional | no superuser is created by the build; the email also promotes a matching account to staff on sign-in |
| `API_PUBLIC_BASE_URL` | no | local-storage URLs are built from the request host |

## 7.7 Discussion — Objectives Against Evidence

| Objective | Evidence in the repo | Status |
| :--- | :--- | :--- |
| Readers can find material by subject, tag and text | `ArticleViewSet.get_queryset` filters + `articles.html` chips | Met |
| A lesson can carry code, media, a quiz and a tutor without a page builder | Editor.js JSON + `renderer.js` allow-list; `CodeSnippet`; `QuizQuestion`; `rag_chat` | Met |
| Editors can publish without a Django admin password | `admin.html` + hash routes + author-scoped actions | Met |
| Paid content is genuinely withheld, not merely hidden | `can_read_article` consulted by detail, quiz, PDF, assistant, view | Met |
| A payment settles exactly once, whoever arrives first | `Purchase.record_payment`/`mark_refunded`/`mark_failed`, `PaymentEvent.event_id` unique | Met |
| The assistant answers beyond the article without pretending the author said it | `SYSTEM_PROMPT` tiering + inline `"Outside the article: …"` | Met |
| The site stays up when a provider is down | `503`/`502` paths, conditional ingestion in `build.sh`, `/healthz/` | Met |
| Every rendered surface is XSS-safe | escaping in `renderer.js`, allow-lists, `.check-chat-markup.mjs`, `.check-video-embed.mjs` | Met |
| Every class a page renders is styled | `.check-assets.mjs` | **Not met** — see §6.7.1 |

## 7.8 Known Limitations and Open Defects

| # | Item | Evidence | Impact |
| :--- | :--- | :--- | :--- |
| L1 | `.skeleton-title` has no CSS rule | `.check-assets.mjs` exit 1; `categories.js:74` | categories loading placeholder is the wrong height |
| L2 | `.card-likes` has no CSS rule | `.check-assets.mjs` exit 1; `renderer.js:606` | a card's like tally is unstyled beside the read link |
| L3 | The login log cannot distinguish "closed tab" from "still reading" | `UserSession.last_seen_at` only | a silent session is "active" for up to the window |
| L4 | `view_count` has no repair hatch | `Article.record_view()` is the only writer | a bad increment cannot be recomputed |
| L5 | The reindex worker is in-process and not durable | `chatbot/indexing.py` | a restart drops a queued reindex; `ingest_articles --purge` repairs |
| L6 | Orphaned vectors are possible after a missed delete signal | `ingest_article()` deletes only its own ids | a filtered search can match a stale vector |
| L7 | A retired Gemini model looks like an outage | `503 chat_unavailable` | verify with `manage.py check_llm` first |
| L8 | No frontend test runner | repo root only has `.check-*.mjs` | DOM behaviour is verified by hand |
| L9 | Paid PDFs use base-14 fonts | `articles/pdf.py` | non-Latin-1 glyphs are normalised or dropped |
| L10 | No consent banner ships with GA4 | `js/analytics.js` | a jurisdiction that requires opt-in needs one added |

---

# Chapter 8 — Conclusion and Future Scope

## 8.1 Conclusion

CSE Hub is a working, deployed learning platform rather than a prototype: four Django apps over thirteen models, a static ES-module client with no build step, JWT authentication verified against Supabase's published keys, an article-scoped RAG tutor that streams, an AI quiz generator whose output is validated deterministically before it is stored, and a Razorpay integration where the amount is derived server-side and settlement is decided by transitions rather than by whichever request arrived first.

The design decisions that carry the most weight are all refusals of convenience:

- **The paywall blanks the body on the server.** CSS that hides text is not a paywall, and a client that can be told `has_access: false` cannot be told a lie about the content.
- **The counters are denormalised but single-writer.** A live `Count()` under `.distinct()` would tax every listing; the cost is a maintenance command, and that command exists.
- **The quiz is stateless.** No attempt table means no "already taken" state to get wrong, and a reader can retry immediately.
- **The reader never frames a pasted URL.** The video id is parsed out and the embed source rebuilt, so an allow-listed host is the only way to get a frame.
- **A provider outage is a real status code.** A stream pulls its first chunk before committing to `200`, so a dead model reads as `503` instead of an empty success.

The two unresolved defects are small and cosmetic (§7.8 L1, L2), and both are visible only because `.check-assets.mjs` refuses to treat a `transition` declaration as a definition.

## 8.2 Limitations

The system is single-tenant in the sense that matters: one paid price per article in one currency, one payment provider, one language, and no editorial workflow beyond draft/published. There is no comments system, no newsletter, no subscription tier, no certificate, no code execution sandbox, and no mobile app. Content search is a database `icontains`, not a ranked index. The assistant's cost is bounded by two throttle windows, not by a budget model. Moderation is a ban flag an editor sets by hand.

## 8.3 Roadmap

| Feature | Status | Why it is not in the repo |
| :--- | :--- | :--- |
| Judge / online code execution with test cases | `[Planned / Not Yet Implemented in Repo]` | the `problems` app was removed; `Problem`/`TestCase`/`Submission` no longer exist (models dropped by migration, directory deleted) |
| Persistent quiz attempts, history and certificates | `[Planned / Not Yet Implemented in Repo]` | the quiz is deliberately stateless; there is no `QuizAttempt` table, no `localStorage` record, and no claim about earlier attempts |
| Comments / threaded discussion | `[Planned / Not Yet Implemented in Repo]` | no model, route or UI |
| Newsletter / email digest | `[Planned / Not Yet Implemented in Repo]` | no mail dependency in `requirements.txt`, no subscription model, no SMTP settings |
| Subscriptions, plans, multi-currency pricing | `[Planned / Not Yet Implemented in Repo]` | `Purchase` is one attempt for one article; `currency` defaults to `INR` and is never varied |
| Code execution sandbox inside articles | `[Planned / Not Yet Implemented in Repo]` | code is displayed and highlighted only; nothing runs it |
| Embeddable/third-party video beyond YouTube and Vimeo | `[Planned / Not Yet Implemented in Repo]` | the allow-list is exactly those hosts plus `youtube-nocookie`; anything else degrades to a link |
| Server-side view deduplication | `[Planned / Not Yet Implemented in Repo]` | `recordViewOnce()` guards in `sessionStorage`; the server has no per-view rows to dedupe against |
| Full-text ranked search (Postgres FTS / vector) | `[Planned / Not Yet Implemented in Repo]` | listing uses DRF `SearchFilter`, i.e. `icontains` |
| Real queue for reindexing | `[Planned / Not Yet Implemented in Repo]` | `enqueue_reindex()` runs an in-process daemon thread; it is the documented seam for a real queue |
| Native mobile client | `[Planned / Not Yet Implemented in Repo]` | the frontend is a static site |

---

# Adapted List of Figures

The template's figure list assumes screens that this build does not have. The list below replaces them with figures that are genuinely capturable from the repository. Each row names the screen and where it lives, so a figure can be reproduced without guessing.

Figures 4.2–4.8b already exist as rendered files in [`figures/`](./figures/), named `fig-4-<section>-<slug>.svg` and `.png` (sizes and placement notes in [`figures/README.md`](./figures/README.md)) — insert them directly rather than re-drawing them. The screens (Figs. 1.1–1.2, 5.1–5.15, 7.x) still have to be captured from the running app.

| Fig. | Caption | Source |
| :--- | :--- | :--- |
| 1.1 | Home page: hero, continue-reading rail, featured lessons | `index.html` |
| 1.2 | Article library with search and category/tag filter chips | `articles.html` |
| 2.1 | Use case diagram (actors and 16 use cases) | `figures/fig-4-5-use-case-diagram` |
| 2.2 | Context-level DFD | `figures/fig-4-4-dfd-level-0-context` |
| 3.1 | Feasibility summary and requirement trace | `docs/01` |
| 4.2 | Three-tier architecture | `figures/fig-4-2-three-tier-architecture` |
| 4.3 | ER diagram (13 models) | `figures/fig-4-3-entity-relationship-diagram` |
| 4.4a | DFD Level 0 (context) | `figures/fig-4-4-dfd-level-0-context` |
| 4.4b | DFD Level 1 (six processes) | `figures/fig-4-4-dfd-level-1-core-processes` |
| 4.5 | Use case diagram | `figures/fig-4-5-use-case-diagram` |
| 4.6a | Activity: reader opens → buys → learns | `figures/fig-4-6-1-reader-open-an-article-learn-and-optionally-buy` |
| 4.6b | Activity: editor authors and publishes | `figures/fig-4-6-2-editor-author-and-publish-an-article` |
| 4.7a | Sequence: sign-in, JWKS verification, session heartbeat | `figures/fig-4-7-1-sign-in-jwt-verification-and-session-heartbeat` |
| 4.7b | Sequence: streaming RAG answer | `figures/fig-4-7-2-streaming-rag-question` |
| 4.7c | Sequence: checkout and authoritative webhook | `figures/fig-4-7-3-checkout-and-authoritative-webhook` |
| 4.8a | Class diagram: domain models | `figures/fig-4-8-1-domain-models-and-the-reaction-manager` |
| 4.8b | Class diagram: views, serializers and services | `figures/fig-4-8-2-services-views-and-serializers` |
| 5.1 | Article reader: progress bar, table of contents, code block | `article.html` |
| 5.2 | Quiz dialog: single question, difficulty badge, progress | `js/quiz.js` + `css/quiz.css` |
| 5.3 | Assistant drawer: streamed reply with code and list markup | `js/chat.js` + `css/chat.css` |
| 5.4 | Paywalled article: excerpt, price and Buy CTA | `article.html` + `js/payments.js` |
| 5.5 | Razorpay checkout sheet with prefilled contact | provider-hosted |
| 5.6 | Categories page: subject grid and grouped tag cloud | `categories.html` |
| 5.7 | Profile page: display fields and purchased lessons | `profile.html` |
| 5.8 | Admin dashboard | `admin.html#/` |
| 5.9 | Admin article editor with required-field marks | `admin.html#/articles/new` |
| 5.10 | Admin quiz review dialog | `admin.html` → “Review quiz” |
| 5.11 | Admin taxonomy page | `admin.html#/taxonomy` |
| 5.12 | Admin login log with active-window summary | `admin.html#/logins` |
| 5.13 | Admin users page with ban action | `admin.html#/users` |
| 5.14 | Admin payments log with status filters | `admin.html#/payments` |
| 5.15 | Swagger UI over the generated OpenAPI schema | `/api/docs/` |
| 6.1 | Frontend invariant checks: passing suites | terminal (`node .check-*.mjs`) |
| 6.2 | `.check-assets.mjs` reporting the two unstyled classes | terminal |
| 6.3 | Backend suite summary | terminal (`manage.py test`) |
| 7.1 | Render deploy log showing the Python-version guard and seed steps | Render dashboard |
| 7.2 | `/healthz/` healthy and degraded responses | browser / `curl` |
| 7.3 | Vercel cache headers per asset class | `frontend/vercel.json` |

### Adapted List of Tables

| Table | Caption |
| :--- | :--- |
| 1.1 | Functional requirements by actor |
| 2.1 | Non-functional requirements and how each is satisfied |
| 3.1 | Feasibility: technical, economic, operational |
| 4.1 | Repository structure |
| 4.2 | Relationship cardinalities and delete behaviour |
| 5.1 | Table inventory (13 tables) |
| 5.2 | Data dictionary per table |
| 5.3 | REST API catalogue |
| 5.4 | Payment state transitions |
| 6.1 | Test inventory (524 methods across 17 files / 76 classes) |
| 6.2 | Sample test cases |
| 6.3 | Frontend invariant checks and observed output |
| 6.4 | Manual acceptance checklist |
| 6.5 | Requirement-to-test traceability |
| 7.1 | Environment matrix |
| 7.2 | Build pipeline steps |
| 7.3 | Environment variables |
| 7.4 | Objectives against evidence |
| 7.5 | Known limitations |
| 8.1 | Roadmap with implementation status |

---

# Appendix A — Dependencies (`requirements.txt`)

Direct dependencies only; transitive packages are left to pip's resolver.

| Package | Version | Role |
| :--- | :--- | :--- |
| `Django` | 6.0.3 | framework |
| `djangorestframework` | 3.16.0 | API |
| `django-cors-headers` | 4.7.0 | cross-origin calls from Vercel |
| `django-environ` | 0.12.0 | `.env` and DSN parsing |
| `django-filter` | 25.1 | list filters |
| `drf-spectacular` | 0.29.0 | OpenAPI schema, Swagger, ReDoc |
| `whitenoise` | 6.9.0 | static files from Gunicorn |
| `gunicorn` | 23.0.0 | WSGI server |
| `psycopg[binary]` | 3.3.3 | PostgreSQL driver (v3) |
| `PyJWT[crypto]` | 2.10.1 | ES256 verification for Supabase tokens |
| `cloudinary` | 1.44.0 | image CDN |
| `django-cloudinary-storage` | 0.3.0 | storage backend (wrapped by `CloudinaryArticleStorage`) |
| `Pillow` | 12.1.0 | resize/WebP/EXIF |
| `razorpay` | 2.0.1 | orders, payments, webhook HMAC |
| `reportlab` | 5.1.0 | paid-article PDF |
| `pinecone` | 7.3.0 | vector index |
| `pydantic` | 2.12.5 | structured quiz drafts |
| `langchain-core` | 1.6.0 | message/prompt types |
| `langchain-google-genai` | 4.3.5 | Gemini client |
| `langchain-pinecone` | 0.2.13 | vector store adapter (caps Python < 3.14) |
| `langchain-text-splitters` | 1.1.2 | chunking for ingestion |

`psycopg2-binary` is not listed; `psycopg` v3 is the driver the settings select. `pytest`, `flake8`, `black` and `mypy` are not dependencies — the suite is Django's own runner.

---

# Appendix B — Installation and Configuration

```bash
git clone <repo> && cd CSEHub
python -m venv .venv
.venv\Scripts\activate            # Windows;  source .venv/bin/activate on POSIX
pip install -r requirements.txt

copy backend\.env.example backend\.env
# edit SECRET_KEY, DATABASE_URL, SUPABASE_URL, and (optionally) Cloudinary/RAG/Razorpay

python backend/manage.py migrate
python backend/manage.py seed
python backend/manage.py runserver
```

Frontend, in a second terminal:

```bash
python -m http.server 3000 --directory frontend
```

`API_BASE_URL` in `frontend/js/config.js` already points localhost at `127.0.0.1:8000`, so no edit is needed for local work. Add the frontend origin to `CORS_ALLOWED_ORIGINS` and `CSRF_TRUSTED_ORIGINS`.

Management commands:

| Command | Purpose |
| :--- | :--- |
| `seed` | idempotent sample categories, tags, articles, snippets and quiz questions |
| `seed_engagement` | sample reactions and view counts; views are written first and reactions are capped so they can never exceed them (`--max` ≤ 100 users, `--views-max` ≤ 10 000) |
| `recompute_reaction_counts` | repair drift in `like_count`/`dislike_count` |
| `rewrite_image_urls --from … --to … [--strip-extension]` | repoint stored image URLs without moving bytes |
| `ingest_articles [--slug S] [--purge]` | synchronous RAG indexing; `--purge` clears orphaned vectors and refuses `--slug` |
| `generate_quiz <slug> [--count N] [--replace-ai] [--activate]` | CLI form of quiz generation |
| `check_llm --model <id>` | probe generation, system instruction, streaming and structured output |

---

# Appendix C — Route Index

| Group | Prefix | Routes |
| :--- | :--- | :--- |
| Ops | `/healthz/`, `/api/schema/`, `/api/docs/`, `/api/redoc/`, `/admin/` | 5 |
| Users | `/api/me/`, `/api/auth/session/`, `/api/auth/session/logout/`, `/api/auth/sessions/`, `/api/auth/sessions/summary/`, `/api/auth/users/`, `/api/auth/users/summary/`, `/api/auth/users/<pk>/ban/`, `/api/auth/users/<pk>/unban/` | 9 |
| Taxonomy | `/api/categories/`, `/api/categories/<id>/`, `/api/tags/`, `/api/tags/<id>/` | 4 resources |
| Articles | `/api/articles/`, `/api/articles/<slug>/`, `/api/articles/slug-check/`, `/api/articles/<slug>/view/`, `/api/articles/<slug>/react/`, `/api/articles/<slug>/pdf/`, `/api/articles/<slug>/reindex/`, `/api/uploads/images/` | 8 |
| Quiz | `/api/articles/<slug>/quiz/`, `/quiz/submit/`, `/quiz/generate/`, `/quiz/review/`, `/quiz/review/<question_id>/` | 5 |
| Assistant | `/api/articles/<slug>/ask/`, `/ask/stream/`, `/conversation/` | 3 |
| Payments | `/api/payments/checkout/`, `/verify/`, `/my-purchases/`, `/webhook/razorpay/`, `/purchases/`, `/purchases/summary/` | 6 |

Status codes in use: `200`, `201`, `202`, `204`, `400`, `401`, `402`, `403`, `404`, `409`, `413`, `415`, `429`, `500`, `502`, `503`.

---

# Appendix D — Sample Request/Response Pairs

### D.1 Sign-in identity

```http
GET /api/me/ HTTP/1.1
Authorization: Bearer <supabase-es256-token>
```

```json
{
  "id": 42,
  "email": "reader@example.com",
  "username": "reader",
  "display_name": "Reader",
  "avatar_url": "https://lh3.googleusercontent.com/…",
  "is_admin": false
}
```

### D.2 Session heartbeat

```http
POST /api/auth/session/
Authorization: Bearer <token>
```

```json
{ "session_key": "4d2c…", "created": true,
  "logged_in_at": "2026-12-10T09:00:00Z",
  "last_seen_at": "2026-12-10T09:00:00Z",
  "logged_out_at": null }
```

### D.3 Paid article, no access

```http
GET /api/articles/graph-traversal-in-practice/ HTTP/1.1
```

```json
{
  "slug": "graph-traversal-in-practice",
  "title": "Graph Traversal in Practice",
  "excerpt": "BFS and DFS, and when the difference matters.",
  "featured_image": "https://res.cloudinary.com/…/cover.webp",
  "is_paid": true,
  "price": "499.00",
  "has_access": false,
  "content": null,
  "code_snippets": [],
  "video_url": "",
  "quiz_question_count": 0
}
```

### D.4 Reaction (authenticated)

```http
POST /api/articles/graph-traversal-in-practice/react/
Authorization: Bearer <token>
Content-Type: application/json

{ "value": "like" }
```

```json
{ "value": "like", "like_count": 13, "dislike_count": 1 }
```

### D.5 Quiz fetch and grade

```http
GET /api/articles/two-sum-explained/quiz/
```

```json
{
  "total": 3,
  "questions": [
    { "id": 7, "difficulty": "beginner",
      "prompt": "What is the time complexity of the hash-map solution?",
      "options": [ {"id": 0, "text": "O(1)"},
                   {"id": 1, "text": "O(n)"},
                   {"id": 2, "text": "O(n log n)"},
                   {"id": 3, "text": "O(n²)"} ] }
  ]
}
```

```http
POST /api/articles/two-sum-explained/quiz/submit/
Content-Type: application/json

{ "answers": [ { "question_id": 7, "option_id": 1 } ] }
```

```json
{ "score": 1, "total": 1, "percent": 100,
  "results": [ { "question_id": 7, "chosen_option_id": 1,
                 "correct_option_id": 1, "is_correct": true,
                 "explanation": "One pass over the array, with a hash map for the complement." } ] }
```

### D.6 Assistant stream (SSE)

```http
POST /api/articles/two-sum-explained/ask/stream/
Authorization: Bearer <token>
Content-Type: application/json

{ "question": "Why does the hash map make this linear?" }
```

```text
data: {"type":"delta","text":"A hash map turns the "}
data: {"type":"delta","text":"complement lookup into O(1), "}
data: {"type":"delta","text":"so the single pass stays linear."}
data: {"type":"done","conversation":{ … }}
```

A throttled caller receives `429` **before** the question is written; a provider that fails before the first chunk receives `503 chat_unavailable` as an ordinary JSON error, not a stream.

### D.7 Checkout

```http
POST /api/payments/checkout/
Authorization: Bearer <token>
Content-Type: application/json

{ "slug": "graph-traversal-in-practice" }
```

```json
{
  "purchase_id": 91,
  "slug": "graph-traversal-in-practice",
  "key_id": "rzp_test_…",
  "order_id": "order_NxAbC123",
  "amount": 49900,
  "currency": "INR",
  "name": "CSE Hub",
  "description": "Graph Traversal in Practice",
  "prefill": { "name": "Reader", "email": "reader@example.com", "contact": "+919876543210" }
}
```

An already-owned article returns `{"already_owned": true, "slug": "…"}` with no order.

### D.8 Webhook delivery

```http
POST /api/payments/webhook/razorpay/
X-Razorpay-Signature: <hmac over the raw body>
X-Razorpay-Event-Id: evt_NxAbC123
Content-Type: application/json

{"event":"payment.captured","payload":{"payment":{"entity":{ … }}}}
```

```json
{ "status": "ok" }
```

Replaying the same `X-Razorpay-Event-Id` returns `{"status": "duplicate"}` and changes nothing; a failure applying the event returns `500` with `processed_at` left null so Razorpay redelivers.

### D.9 Health probe

```http
GET /healthz/
```

```json
{ "status": "ok" }
```

`200` when `SELECT 1` succeeds, `503 {"status": "degraded"}` when it does not. `HEAD` answers without touching the database.
