# Chapters 1–3: Introduction, Literature Review & Proposed System

## Abstract

CSE Hub is a full-stack computer-science learning and publishing platform. The backend is Django 6.0.3 with Django REST Framework over PostgreSQL, authenticated by Supabase-issued ES256 JSON Web Tokens verified against the project's published JWKS endpoint; the frontend is a dependency-free static site of seven pages and plain ES modules. An article is stored as an Editor.js document with separate `CodeSnippet` rows, an optional video link and a per-article bank of `QuizQuestion` rows, so one canonical body feeds the reader, the PDF edition and the retrieval index.

Three features define the project. The **article assistant** retrieves chunks filtered to the article being read and, when that article does not cover the question, answers from general computer-science knowledge while marking the shift inline instead of refusing. The **quiz is stateless**: grading writes nothing, so a reader may retake immediately, and the page never claims knowledge of an earlier attempt. **Paid access is enforced on the server** — one helper, `can_read_article`, is consulted by the detail serializer, the quiz, the PDF and the assistant routes — and settlement is decided by a single set of `Purchase` transitions, so a retried card or a replayed webhook cannot grant access twice. Article images are optimised to WebP before storage, and a paid article has a ReportLab PDF edition built without a browser.

The system is verified by **524 Django tests** (last full run `OK` in 572 s) and six dependency-free Node scripts that pin frontend invariants: module imports, per-page asset coverage, editor-tool parity with the backend block allow-list, video-embed derivation, assistant markup safety, and colour contrast in both themes. It is deployed as a Render web service (Gunicorn + WhiteNoise) with the frontend on Vercel, and exposes `/healthz/` for uptime probing. Two cosmetic defects remain open: two class names rendered by the client have no stylesheet rule, which the asset check reports and this report documents rather than hides.

**Keywords:** Django REST Framework, Supabase Auth, JWT/JWKS verification, retrieval-augmented generation, Pinecone, Google Gemini, stateless assessment, Razorpay, server-enforced paywall, static frontend.

> Front matter that is institutional rather than technical — title page, declaration, certificate, acknowledgement, table of contents — is not reproduced here; the numbered chapters below supply the content those pages reference.

---

# Chapter 1: Introduction

## 1.1 Background

Computer Science and Engineering students learn from a mix of long-form articles, documentation, video walkthroughs, code samples and general-purpose AI chat tools. Each lives in a different tab, and the AI tool usually has no access to the article the reader is studying. CSE Hub was built to keep those activities on one page.

**CSE Hub** is a full-stack computer-science learning and publishing platform:

- **Backend:** Django 6.0.3 + Django REST Framework 3.16.0 (`backend/`).
- **Frontend:** dependency-free static HTML, CSS and ES modules (`frontend/`), served by Vercel in production or nginx in Docker.
- **Data:** PostgreSQL in deployment and Docker; SQLite `:memory:` during tests when no test database URL is configured.
- **Document model:** articles are stored as Editor.js JSON, with separate `CodeSnippet` rows, an optional article-level `video_url`, and taxonomy (`Category` / `Tag`).
- **Learning features:** stateless multiple-choice quizzes, an article-scoped RAG assistant (Pinecone + Google Gemini, synchronous and SSE streaming), reactions, and a locally-stored "Continue reading" rail.
- **Publishing features:** a hash-routed custom admin panel (article authoring, taxonomy, AI quiz review, login log, user moderation, payment log), a server-enforced paywall for paid articles (Razorpay), and a ReportLab PDF edition.

## 1.2 Problem Statement

1. **Fragmented study flow.** Reading, practising, asking questions and downloading notes happen in separate tools; context is lost between them.
2. **Ungrounded AI answers.** A general chatbot cannot tell what the current article actually says, so it cannot distinguish "the article covers this" from "this is general background".
3. **Authoring and moderation gaps in lightweight blogs.** Structured block editing, image optimisation, author-scoped editing, active-session visibility and account moderation are usually missing or patched on.
4. **Unsafe or leaky monetisation.** Premium content needs a server-side gate and idempotent payment settlement; hiding content with CSS or trusting the browser is not a paywall.

## 1.3 Objectives

- Publish structured CSE articles organised by `Category` and `Tag`, with search, filtering, ordering and pagination.
- Let staff authors compose with Editor.js (`paragraph`, `header`, `list`, `quote`, `code`, `image`, `delimiter`, `linkTool`), attach code snippets, preview drafts, and upload optimised images.
- Provide an **article-scoped RAG learning assistant** that retrieves only that article's chunks and keeps a per-user, per-article conversation.
- Provide **stateless quizzes** with shuffled questions/options, instant grading and explanations, plus editor-reviewed AI question drafting.
- Enforce a **paid-article gate** on every content-bearing route and support Razorpay checkout, verified webhooks, and a downloadable PDF edition.
- Authenticate with **Google OAuth via Supabase**, verify ES256 JWTs through the project's JWKS endpoint, and expose session/moderation controls to staff.

## 1.4 Scope

### In scope (implemented)

| Area | Implemented capability |
| :--- | :--- |
| Public library | Article list/detail, search (`title`, `excerpt`), `category__slug` / `tags__slug` / `is_featured` filters, ordering by `created_at`, `title`, `view_count`, 20-per-page pagination |
| Reader | Safe Editor.js rendering, syntax highlighting (highlight.js, if loaded), copy-code buttons, reading progress bar, table of contents, reading-size controls, share/copy-link, like/dislike, view counter, related articles, previous/next pager, breadcrumbs |
| Continue reading | Home-page rail built from `localStorage` (`csehub-reading-history`), showing up to three items with a read-percentage bar |
| Quizzes | Up to five shuffled active questions per request; stateless grading; difficulty badge; no attempt history |
| Assistant | `POST .../ask/` and `POST .../ask/stream/`; per-user conversation; retrieval filtered by `article_id`; burst/daily throttles; selection-based "Ask AI" and a floating assistant button on the article page |
| Payments | Paid articles, Razorpay checkout, HMAC verification, authoritative webhook (capture/failure/refund), admin transaction log |
| PDF | Server-rendered PDF for paid articles the caller can read |
| Admin panel | Dashboard, article list/editor, taxonomy, quiz review + AI generation, login log, user ban/unban, payment log |
| Accounts | Supabase Google sign-in, profile edit (`/api/me/`), heartbeat login sessions, bans enforced on every request |
| Operations | `/healthz/`, OpenAPI schema + Swagger/ReDoc, Docker Compose (PostgreSQL + Gunicorn + nginx), Render `build.sh`/`Procfile`, Vercel static frontend |
| Privacy/UX | Dark/light theme, toast notifications, GA4 on the five public pages, accessible dialogs and focus handling |

### Out of scope / not in the repository

- **Competitive-programming judge.** The former `problems` app (`Problem`, `TestCase`, `Submission`) was removed from the codebase.
- **Persistent quiz attempts / mastery tracking.** There is no `Quiz` or `QuizAttempt` table; grading writes nothing.
- **Comments, newsletters, multi-currency billing, subscription plans, code execution sandbox** — `[Planned / Not Yet Implemented in Repo]`.

## 1.5 Advantages

- **One server-side access rule.** `apps/payments/access.py::can_read_article` is consulted by the article serializer, quiz, PDF, ask routes and conversation history, so the paywall cannot drift between features.
- **No frontend build step.** Plain ES modules and CSS load directly; the only runtime dependencies are CDN scripts (Editor.js tools, Supabase JS, Razorpay Checkout, highlight.js) and the backend API.
- **Idempotent, recoverable state.** Reaction changes go through one manager; view counts use `F()` expressions; webhook deliveries are keyed by `event_id`; `Purchase` transitions are centralised.
- **Graceful degradation.** Missing Pinecone/Gemini or Razorpay credentials do not stop the site: those routes answer `503`, while articles and free reading keep working.
- **Operational visibility.** The admin panel exposes active sessions, ban state and payment settlement without requiring the Django admin, which ordinary editors cannot log into.

---

# Chapter 2: Literature Review

## 2.1 Existing Approaches and Platforms

The comparison below is practical and feature-based, not a citation of published research.

| Platform / category | Strengths | What CSE Hub does differently |
| :--- | :--- | :--- |
| General blogging platforms (Medium, Dev.to) | Large audience, clean reading UI, tags | Adds per-article RAG Q&A, integrated quizzes, AI quiz drafting, a PDF edition and a server-side paywall |
| Documentation sites (Docusaurus, GitBook) | Versioned Markdown, fast static hosting, good code blocks | Content is edited in a database-backed admin panel rather than requiring a Git build; adds reactions, sessions, payments and conversation history |
| Coding portals (GeeksforGeeks, LeetCode articles) | Large DSA catalogue, practice, curated tracks | Lightweight self-hosted stack; the assistant is scoped to the article being read, and quizzes are editor-reviewed |
| Generic AI chatbots (ChatGPT, Gemini web) | Strong general CS explanations | Answers arrive inside the article, retrieve that article's chunks first, and persist a per-article thread; the assistant is explicitly allowed to mark general-knowledge answers as "Outside the article" |
| Headless CMS + custom frontend | Flexible content modelling | CSE Hub ships a concrete Editor.js document schema, a static client, and domain features (quiz, RAG, paid editions) rather than leaving them as integration work |

## 2.2 Comparative Analysis

The recurring gap is **integration, not missing components**: each capability exists somewhere, but a learner still has to carry context between them. CSE Hub connects the pieces through one data model:

- Editor.js JSON + `CodeSnippet` rows give one canonical article body used by the reader, the PDF renderer and RAG ingestion.
- `QuizQuestion` rows hang off the same article, so a quiz is part of the lesson rather than a separate product.
- `Conversation` is unique per `(user, article)`, so the assistant's memory is scoped to the page the reader is on.
- `Purchase` rows and `can_read_article` make paid access a property of the article body, not a UI state.

The platform deliberately avoids a build pipeline, a task queue and a second datastore for sessions. A daemon-thread indexing worker and Django models cover the current scale; the trade-offs are documented as limitations in Chapter 8.

## 2.3 Research / Tool Gaps Addressed

1. **Context-locked assistance.** Retrieval is filtered by `article_id` in the `articles` Pinecone namespace, and the prompt is a tutor prompt: answer from the article when possible, otherwise answer from general CS knowledge and mark the shift inline. This avoids both "quote machine" refusals and silent hallucination.
2. **Editor-controlled AI assessment.** Generated questions are validated before storage (four distinct options, answer index 0–3, an exact evidence quote found in the article text, no duplicate prompt) and stored inactive by default. AI rows can be replaced without touching hand-written ones.
3. **One free/paid pipeline.** An article is marked `is_paid` with a rupee `price`; the API withholds `content`, `code_snippets`, `video_url` and quiz availability, and answers `402` on quiz, PDF, ask, stream and history routes until the reader owns it.
4. **Honest presence and moderation.** Supabase owns the token; CSE Hub records a `UserSession` keyed by the `session_id` claim, treats freshness (default 30 minutes) as "active", and enforces bans locally on every request.

---

# Chapter 3: Proposed System

## 3.1 System Overview

CSE Hub is a decoupled three-tier system:

1. **Presentation tier — `frontend/`**
   Static HTML pages + ES modules. `js/api.js` wraps `fetch` with bearer-token injection, timeouts, retry-on-read and blob support; page modules own rendering and interaction.
2. **Application tier — `backend/`**
   Django + DRF. Viewsets and APIViews enforce permissions, serializers shape payloads, and service modules hold domain logic (`access.py`, `ingestion.py`, `rag_chat.py`, `quiz_ai.py`, `pdf.py`, `media.py`).
3. **Data & external services tier**
   PostgreSQL; Supabase Auth (Google OAuth + JWKS); Pinecone (vectors); Google Gemini (chat, embeddings, structured quiz output); Razorpay (orders, checkout, webhooks); Cloudinary or local filesystem for article images.

## 3.2 Core Modules

| Module | Location | Responsibilities |
| :--- | :--- | :--- |
| Users & auth | `backend/apps/users/` | `User` (email login, `supabase_uid`, profile, ban fields), `UserSession`, `SupabaseJWTAuthentication`, `/api/me/`, session heartbeat/log, admin ban/unban |
| Articles & taxonomy | `backend/apps/articles/` | `Category`, `Tag`, `Article`, `ArticleTag`, `CodeSnippet`, `ArticleReaction`, `QuizQuestion`; publishing permissions; image upload/optimisation; PDF; AI quiz drafting; RAG reindex endpoint |
| RAG chatbot | `backend/apps/chatbot/` | `Conversation`, `Message`; Editor.js→text flattening; Pinecone ingestion/removal; Gemini sync & streaming answers; throttles; background indexing |
| Payments & access | `backend/apps/payments/` | `Purchase`, `PaymentEvent`; `can_read_article`; Razorpay gateway wrapper; checkout/verify/webhook; admin purchase log |
| Frontend client | `frontend/` | 7 pages + `404.html`; API bindings; auth state; renderer; quiz; chat; payments; download; admin panel; theme/toast/navbar/analytics |
| Project/ops | `backend/core/`, root | Settings, URL routing, `/healthz/`, Docker, `build.sh`, `Procfile`, frontend checks |

## 3.3 Functional Requirements

| ID | Requirement | Implementation reference |
| :--- | :--- | :--- |
| **FR1** | Sign in with Google through Supabase; auto-provision/link a local `User` from verified JWT claims | `apps/users/authentication.py`, `frontend/js/auth.js` |
| **FR2** | Read/update own profile (`username`, `display_name`, `avatar_url`); `email` and `is_admin` are read-only | `UserProfileSerializer`, `MeView` |
| **FR3** | Record login sessions and expose an admin login log | `SessionPingView`, `SessionEndView`, `UserSessionListView`, admin `#/logins` |
| **FR4** | Ban/unban non-staff accounts; bans take effect on the next request; open sessions close | `User.ban()`/`unban()`, `UserBanView`, admin `#/users` |
| **FR5** | Browse/search/filter/sort published articles; drafts stay out of public listings | `ArticleViewSet.get_queryset`, `ArticleFilterSet` |
| **FR6** | Render Editor.js content safely, including code, images, links and a validated video embed | `frontend/js/renderer.js`, `videoEmbed()` |
| **FR7** | Record a view once per browser session; never count staff previews or locked pages | `Article.record_view()`, `view` action, `recordViewOnce()` |
| **FR8** | Set or clear a like/dislike; one reaction row per reader per article | `ArticleReactionManager.set_reaction`, `react` action |
| **FR9** | Take a stateless quiz of up to five shuffled questions and receive graded results with explanations | `quiz`, `quiz_submit` actions; `frontend/js/quiz.js` |
| **FR10** | Generate quiz drafts with AI, review/edit/delete them, keep hand-written questions on replacement | `quiz_ai.py`, `generate_quiz`, `quiz_review*`, admin review dialog |
| **FR11** | Ask the assistant about an article, streamed or whole; load the stored conversation | `apps/chatbot/views.py`, `frontend/js/chat.js` |
| **FR12** | Buy a paid article via Razorpay; unlock only after verified settlement; list owned articles | `CheckoutView`, `VerifyPaymentView`, `MyPurchasesView` |
| **FR13** | Settle capture/failure/refund via signed webhook, idempotently | `RazorpayWebhookView`, `Purchase.record_payment`/`mark_refunded`/`mark_failed` |
| **FR14** | Download a paid article as PDF when access is held | `pdf` action, `apps/articles/pdf.py`, `frontend/js/download.js` |
| **FR15** | Admin panel: dashboard, article CRUD, taxonomy, image upload, reindex, quiz review, logins, users, payments | `frontend/admin.html`, `frontend/js/admin.js` |
| **FR16** | Show a "Continue reading" rail with read progress from local storage | `frontend/js/home.js` |

## 3.4 Non-Functional Requirements

| ID | Requirement | How it is met |
| :--- | :--- | :--- |
| **NFR1 — Security** | Tokens verified, not trusted | ES256 signature + `aud`/`iss` check via JWKS; banned/disabled accounts refused on every request; no shared JWT secret |
| **NFR2 — Content safety** | No untrusted HTML reaches the DOM | Renderer escapes values, allows only a small inline tag set, restricts URLs to http(s), derives video embeds from an allow-list and a parsed id |
| **NFR3 — Paywall integrity** | Body withheld by the server | Detail serializer blanks content; quiz/PDF/ask/history consult `can_read_article`; PDF marked `private, no-store` |
| **NFR4 — Payment integrity** | No double grant or lost refund | `Purchase` transitions are centralised; `refunded` is terminal; `PaymentEvent.event_id` is unique; webhook HMAC is computed over the raw body |
| **NFR5 — Consistency** | Counters cannot drift silently | Reactions use one atomic manager; view counts use `F()`; reaction tally repair command exists |
| **NFR6 — Performance** | Listings stay bounded | 20-per-page pagination, `select_related`/prefetch on articles, denormalised tallies, 1600 px/WebP image optimisation, 500-token/3-chunk chat budget, 6-message history |
| **NFR7 — Reliability** | Optional providers do not block boot | Missing RAG keys → `503` on assistant/reindex; missing Razorpay keys → `503` on checkout; index work is queued and swallowed after commit |
| **NFR8 — Operability** | Deployable and observable | `/healthz/` DB probe, OpenAPI schema/docs, Docker Compose, Render build script, Vercel static config, admin log pages |
| **NFR9 — Accessibility/UX** | Usable on phone and desktop | `100dvh` chat drawer, focus trapping in dialogs, skip links, ARIA labels, theme-aware contrast (checked by `.check-contrast.mjs`) |
| **NFR10 — Maintainability** | Invariants are executable | Django tests across four apps; dependency-free Node checks for imports, assets, editor tools, video embeds, chat markup and contrast |

## 3.5 Feasibility Study

- **Technical feasibility.** The stack is standard Python/Django plus browser-native modules; no bundler or SPA framework is required. ReportLab is pure Python, so the `python:3.12-slim` image needs no pango/cairo. Supabase handles OAuth, so the project stores no passwords.
- **Operational feasibility.** Local development needs Python and a database; SQLite in-memory is used automatically by the test runner. Docker Compose provides PostgreSQL + Gunicorn + nginx. The admin panel covers routine publishing and moderation without Django-admin credentials.
- **Economic feasibility.** The design targets free/low-cost tiers: Vercel for static hosting, Render for the API, Supabase Auth, Pinecone and Gemini Flash-Lite for retrieval/generation, Cloudinary for durable images. Paid articles via Razorpay provide a direct revenue path, and optional providers can be left unconfigured.
- **Schedule feasibility.** The repository already implements the full loop (author → publish → read → quiz/ask → pay → download → moderate), so the remaining report work is documentation, screenshots and evaluation rather than new feature construction.
