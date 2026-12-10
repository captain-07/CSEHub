# Chapter 4: System Design — Architecture & Diagrams

All diagrams describe the **current repository**. The database has 13 models across four apps; the frontend is a static ES-module client; the backend is a Django/DRF API.

Every diagram appears twice: as a **rendered SVG** in [`figures/`](./figures/) (embed this file in the report) and as the **Mermaid source** immediately beside it (edit and re-render). A PNG of each figure also sits beside it for Word/LaTeX, which handle SVG inconsistently — see [`figures/README.md`](./figures/README.md) for pixel sizes and placement notes. The SVGs are not screenshots — they are generated from that source, so a corrected model list cannot drift from the picture. Re-render after an edit with any Mermaid renderer, e.g. `npx -y @mermaid-js/mermaid-cli -i in.mmd -o out.svg -b white`, or the public `https://mermaid.ink/svg/<base64url>` endpoint. A white background is used so the diagrams stay legible when pasted into a printed page.

---

## 4.1 Repository Structure

```text
CSEHub/
├── backend/
│   ├── apps/
│   │   ├── articles/
│   │   │   ├── management/commands/   # seed, seed_engagement, generate_quiz,
│   │   │   │                          # recompute_reaction_counts, rewrite_image_urls
│   │   │   ├── migrations/            # 0001_initial … 0012_quizquestion_difficulty
│   │   │   ├── admin.py  models.py  serializers.py  views.py  urls.py
│   │   │   ├── permissions.py         # IsAuthorOrReadOnly, IsArticleAuthorOrSuperuser
│   │   │   ├── media.py               # ImageUploadView (POST /api/uploads/images/)
│   │   │   ├── image_processing.py    # resize / WebP / EXIF handling
│   │   │   ├── storage.py             # CloudinaryArticleStorage
│   │   │   ├── pdf.py                 # ReportLab edition of a paid article
│   │   │   ├── quiz_ai.py             # Gemini structured-output quiz drafting
│   │   │   ├── signals.py             # post-commit RAG indexing hooks
│   │   │   └── tests.py, test_*.py
│   │   ├── chatbot/
│   │   │   ├── management/commands/   # ingest_articles, check_llm
│   │   │   ├── migrations/            # 0001_initial
│   │   │   ├── admin.py  models.py  serializers.py  views.py  urls.py
│   │   │   ├── ingestion.py           # Editor.js → text → Pinecone upsert/delete
│   │   │   ├── indexing.py            # daemon worker + enqueue_reindex
│   │   │   ├── rag_chat.py            # retrieval + Gemini answer/stream
│   │   │   ├── llm.py                 # shared Gemini client (also used by quiz_ai)
│   │   │   ├── throttling.py          # chat burst + daily scopes
│   │   │   └── tests.py, test_*.py
│   │   ├── payments/
│   │   │   ├── migrations/            # 0001_initial, 0002_purchase_contact
│   │   │   ├── access.py              # can_read_article(user, article)
│   │   │   ├── gateway.py             # Razorpay wrapper + HMAC helpers
│   │   │   ├── admin.py  models.py  serializers.py  views.py  urls.py
│   │   │   └── tests.py, test_*.py
│   │   └── users/
│   │       ├── migrations/            # 0001_initial … 0004_user_ban_fields
│   │       ├── authentication.py      # SupabaseJWTAuthentication + OpenAPI scheme
│   │       ├── admin.py  models.py  serializers.py  views.py  urls.py
│   │       └── tests.py, test_*.py
│   ├── core/                          # settings.py, urls.py, views.py (healthz), wsgi.py, tests.py
│   ├── .env.example  manage.py  .coveragerc
├── frontend/
│   ├── index.html  articles.html  article.html  categories.html
│   ├── login.html  profile.html  admin.html  404.html
│   ├── css/                           # 11 stylesheets
│   │   ├── reset.css  style.css  navbar.css  syntax.css
│   │   ├── articles.css  article.css  admin.css
│   │   ├── auth.css  profile.css  quiz.css  chat.css
│   ├── js/                            # 23 top-level modules
│   │   ├── api.js  config.js  supabase.js  auth.js  auth-state.js
│   │   ├── renderer.js  article.js  articles.js  home.js  categories.js
│   │   ├── quiz.js  chat.js  reactions.js  share.js  download.js  payments.js
│   │   ├── profile.js  login.js  admin.js  navbar.js  theme.js  toast.js  analytics.js
│   │   ├── api/                       # articles.js, session.js, users.js, payments.js
│   │   └── editor-tools/              # registry.js, code-block.js, list-block.js, link-block.js
│   ├── favicon.svg  logo.svg  vercel.json
├── docker/                            # docker-entrypoint.sh, nginx.conf
├── docker-compose.yml                 # PostgreSQL 16 + Gunicorn + nginx
├── docker-compose.override.yml        # dev bind-mount + runserver + seeding
├── Dockerfile  Procfile  build.sh  requirements.txt
└── .check-*.mjs                       # frontend invariant checks (Node, no dependencies)
```

> `categories.html` uses `css/articles.css` for its grid/tag styles; there is no separate `categories.css`. The count above matches the 11 files actually present in `frontend/css/`.

---

## 4.2 Three-Tier Architecture

```mermaid
flowchart TB
    subgraph P["Presentation Tier — frontend/ (Vercel / nginx)"]
        Pages["HTML pages: index, articles, article, categories, login, profile, admin, 404"]
        Modules["ES modules: api.js, auth-state.js, renderer.js, quiz.js, chat.js, payments.js, admin.js"]
        Pages --> Modules
    end

    subgraph A["Application Tier — backend/ (Django 6.0.3 + DRF + Gunicorn)"]
        Auth["SupabaseJWTAuthentication<br/>ES256 JWKS + ban check"]
        Articles["Articles API<br/>taxonomy, quiz, media, PDF, reindex"]
        Chat["Assistant API<br/>ask + SSE stream + throttles"]
        Pay["Payments API<br/>checkout, verify, webhook"]
        Users["Users API<br/>profile, sessions, ban/unban"]
        Auth --> Articles
        Auth --> Chat
        Auth --> Pay
        Auth --> Users
    end

    subgraph D["Data & External Services"]
        PG[("PostgreSQL<br/>relational data")]
        Supabase["Supabase Auth<br/>Google OAuth + JWKS"]
        Pinecone[("Pinecone<br/>namespace: articles")]
        Gemini["Google Gemini<br/>chat, embeddings, quiz output"]
        Razorpay["Razorpay<br/>orders + webhooks"]
        Storage["Cloudinary or local media"]
    end

    Modules -- "HTTPS REST + Bearer JWT" --> Auth
    Modules -- "OAuth redirect" --> Supabase
    Modules -- "Checkout sheet" --> Razorpay
    Auth -- "Fetch signing keys" --> Supabase
    Articles --> PG
    Articles --> Storage
    Articles -- "Quiz generation / reindex" --> Gemini
    Articles -- "Vectors" --> Pinecone
    Chat --> PG
    Chat --> Pinecone
    Chat --> Gemini
    Pay --> PG
    Pay --> Razorpay
    Users --> PG
```

![Figure 4.2 — Three-tier architecture: browser, Django/DRF, data and providers.](figures/fig-4-2-three-tier-architecture.svg)

*Figure 4.2 — Three-tier architecture: browser, Django/DRF, data and providers.*


**Request flow in one sentence:** the browser holds a Supabase access token, sends it as `Authorization: Bearer …` to Django, Django verifies it against Supabase's public keys, resolves a local `User`, applies object-level permissions and the paid-access helper, reads/writes PostgreSQL, and calls Pinecone/Gemini/Razorpay/Cloudinary only on the routes that need them.

---

## 4.3 Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ UserSession : "has login sessions"
    User ||--o{ Article : "authors"
    User ||--o{ ArticleReaction : "casts"
    User ||--o{ Purchase : "makes"
    User ||--o{ Conversation : "starts"

    Category ||--o{ Tag : "groups (PROTECT)"
    Category ||--o{ Article : "classifies (SET_NULL)"

    Article ||--o{ ArticleTag : "tagged through"
    Tag ||--o{ ArticleTag : "appears in"
    Article ||--o{ CodeSnippet : "contains"
    Article ||--o{ QuizQuestion : "owns question bank"
    Article ||--o{ ArticleReaction : "receives"
    Article ||--o{ Purchase : "sold as"
    Article ||--o{ Conversation : "discussed in"

    Conversation ||--o{ Message : "contains"

    User {
        bigint id PK
        string email UK
        uuid supabase_uid UK
        string username UK
        string display_name
        url avatar_url
        boolean is_staff
        boolean is_superuser
        boolean is_active
        boolean is_banned
        datetime banned_at
        string ban_reason
        datetime date_joined
    }

    UserSession {
        bigint id PK
        bigint user_id FK
        string session_key UK
        inet ip_address
        string user_agent
        datetime logged_in_at
        datetime last_seen_at
        datetime logged_out_at
    }

    Category {
        bigint id PK
        string name UK
        string slug UK
    }

    Tag {
        bigint id PK
        string name UK
        string slug UK
        bigint category_id FK
    }

    Article {
        bigint id PK
        string title
        string slug UK
        json content
        text excerpt
        url featured_image
        url video_url
        bigint category_id FK
        bigint author_id FK
        boolean is_published
        boolean is_featured
        boolean is_paid
        decimal price
        int like_count
        int dislike_count
        int view_count
        datetime created_at
        datetime updated_at
    }

    ArticleTag {
        bigint id PK
        bigint article_id FK
        bigint tag_id FK
    }

    CodeSnippet {
        bigint id PK
        bigint article_id FK
        string language
        text code
        int order
    }

    QuizQuestion {
        bigint id PK
        bigint article_id FK
        text prompt
        string option_a
        string option_b
        string option_c
        string option_d
        smallint correct_option
        text explanation
        string difficulty
        boolean is_active
        string source
        string ai_model
        datetime created_at
    }

    ArticleReaction {
        bigint id PK
        bigint article_id FK
        bigint user_id FK
        string value
        datetime created_at
        datetime updated_at
    }

    Purchase {
        bigint id PK
        bigint user_id FK
        bigint article_id FK
        string provider
        string provider_order_id UK
        string provider_payment_id
        string contact
        int amount_paise
        string currency
        string status
        string receipt UK
        datetime created_at
        datetime paid_at
    }

    PaymentEvent {
        bigint id PK
        string provider
        string event_id UK
        string event_type
        json payload
        datetime received_at
        datetime processed_at
    }

    Conversation {
        bigint id PK
        bigint user_id FK
        bigint article_id FK
        datetime created_at
    }

    Message {
        bigint id PK
        bigint conversation_id FK
        string role
        text content
        datetime created_at
    }
```

![Figure 4.3 — Entity-relationship diagram: 13 models across four apps.](figures/fig-4-3-entity-relationship-diagram.svg)

*Figure 4.3 — Entity-relationship diagram: 13 models across four apps.*


Key cardinalities enforced by the schema:

| Relationship | Rule |
| :--- | :--- |
| `ArticleTag(article, tag)` | `unique_together`; one tag may appear on many articles |
| `ArticleReaction(article, user)` | `unique_together`; one verdict per reader per article |
| `Conversation(user, article)` | `unique_together`; one thread per reader per article |
| `Tag.category` | `on_delete=PROTECT`; deleting a category with tags returns `409` |
| `Article.category` / `Article.author` | `SET_NULL`; content survives taxonomy/account removal |
| `Purchase.provider_order_id` | unique but nullable (manual comps have no provider order) |

---

## 4.4 Data Flow Diagrams

### DFD Level 0 — Context

```mermaid
flowchart LR
    Reader["Reader / anonymous visitor"]
    Editor["Staff author / admin"]
    Supabase["Supabase Auth"]
    Razorpay["Razorpay"]
    AI["Gemini + Pinecone"]

    System(("CSE Hub Platform"))

    Reader -- "browse, search, quiz, ask, buy" --> System
    System -- "articles, scores, streamed answers, PDF" --> Reader
    Editor -- "draft/publish, images, quiz review, moderation" --> System
    System -- "dashboard, login log, payment log" --> Editor
    Reader -- "Google OAuth" --> Supabase
    System -- "JWKS verification" --> Supabase
    System -- "create order / verify payment" --> Razorpay
    Razorpay -- "signed webhook events" --> System
    System -- "embeddings, similarity query, prompt" --> AI
    AI -- "chunks, answers, quiz drafts" --> System
```

![Figure 4.4a — DFD Level 0 (context): the platform, its actors and external services.](figures/fig-4-4-dfd-level-0-context.svg)

*Figure 4.4a — DFD Level 0 (context): the platform, its actors and external services.*


### DFD Level 1 — Core Processes

```mermaid
flowchart TD
    Reader["Reader"]
    Editor["Staff editor"]
    DB[("PostgreSQL")]
    Vec[("Pinecone")]
    Gemini["Gemini"]
    RZP["Razorpay"]

    P1(("1.0 Authenticate & track session"))
    P2(("2.0 Browse & read articles"))
    P3(("3.0 Author, upload & index content"))
    P4(("4.0 Take / generate quizzes"))
    P5(("5.0 Ask the article assistant"))
    P6(("6.0 Checkout, settle & gate access"))

    Reader -- "Bearer JWT / heartbeat" --> P1
    P1 -- "User, UserSession" --> DB

    Reader -- "filters, slug, view/react" --> P2
    P2 -- "articles, taxonomy, reactions" --> DB

    Editor -- "Editor.js JSON, image, taxonomy" --> P3
    P3 -- "Article, CodeSnippet, Tag" --> DB
    P3 -- "post-commit id" --> P5

    Reader -- "answers" --> P4
    Editor -- "generate / review" --> P4
    P4 -- "QuizQuestion" --> DB
    P4 -- "draft request" --> Gemini

    Reader -- "question" --> P5
    P5 -- "access check" --> P6
    P5 -- "filter by article_id" --> Vec
    P5 -- "prompt + history" --> Gemini
    P5 -- "Conversation, Message" --> DB

    Reader -- "buy / verify" --> P6
    P6 -- "order / HMAC" --> RZP
    RZP -- "capture / fail / refund" --> P6
    P6 -- "Purchase, PaymentEvent" --> DB
```

![Figure 4.4b — DFD Level 1: six core processes and their data stores.](figures/fig-4-4-dfd-level-1-core-processes.svg)

*Figure 4.4b — DFD Level 1: six core processes and their data stores.*


---

## 4.5 Use Case Diagram

```mermaid
flowchart LR
    Anon(["Anonymous visitor"])
    Reader(["Signed-in reader"])
    Editor(["Staff author"])
    Admin(["Administrator"])
    Hook(["Razorpay webhook"])

    subgraph CSEHub["CSE Hub"]
        UC1["Browse / search / filter articles"]
        UC2["Read free article & record view"]
        UC3["Take a stateless quiz"]
        UC4["Sign in with Google"]
        UC5["Like / dislike an article"]
        UC6["Ask the article assistant"]
        UC7["Buy a paid article"]
        UC8["Download paid PDF"]
        UC9["Edit profile"]
        UC10["Author & publish articles / upload images"]
        UC11["Generate & review AI quizzes"]
        UC12["Manage categories & tags"]
        UC13["View login log"]
        UC14["Ban / unban readers"]
        UC15["Audit payments"]
        UC16["Settle capture / failure / refund"]
    end

    Anon --> UC1
    Anon --> UC2
    Anon --> UC3
    Anon --> UC4

    Reader --> UC1
    Reader --> UC2
    Reader --> UC3
    Reader --> UC5
    Reader --> UC6
    Reader --> UC7
    Reader --> UC8
    Reader --> UC9

    Editor --> UC10
    Editor --> UC11
    Editor --> UC12

    Admin --> UC10
    Admin --> UC11
    Admin --> UC12
    Admin --> UC13
    Admin --> UC14
    Admin --> UC15

    Hook --> UC16
```

![Figure 4.5 — Use case diagram: anonymous visitor, reader, author, administrator and webhook.](figures/fig-4-5-use-case-diagram.svg)

*Figure 4.5 — Use case diagram: anonymous visitor, reader, author, administrator and webhook.*


Notes grounded in permissions:

- `react` requires authentication but not staff (`AUTHENTICATED_ACTIONS`).
- `quiz`, `quiz/submit`, `view`, `pdf` are public actions; the paid gate is the explicit `can_read_article` check.
- `slug-check`, `reindex`, quiz generation/review, article writes, taxonomy writes and image upload are admin actions.
- The login log, user list and payment log are `IsAdminUser`; ban/unban additionally refuses the caller and staff accounts.

---

## 4.6 Activity Diagrams

### 4.6.1 Reader: open an article, learn, and optionally buy

```mermaid
flowchart TD
    Start(["Open article.html?slug=..."]) --> Fetch["GET /api/articles/{slug}/"]
    Fetch --> Access{"has_access?"}
    Access -- "true" --> Render["Render body, snippets, video, quiz, assistant"]
    Access -- "false" --> Pitch["Render excerpt + cover + Buy CTA"]
    Pitch --> Buy{"Reader buys?"}
    Buy -- "no" --> End(["Leave page"])
    Buy -- "yes" --> Checkout["POST /api/payments/checkout/"]
    Checkout --> Sheet["Razorpay checkout sheet"]
    Sheet --> Verify["POST /api/payments/verify/"]
    Verify --> Verified{"signature + capture valid?"}
    Verified -- "yes" --> Unlock["Reload article: body + quiz + assistant + PDF"]
    Verified -- "pending" --> Wait["Wait for webhook payment.captured"]
    Wait --> Unlock
    Render --> Learn["Take quiz / ask assistant / share / download"]
    Learn --> End
    Unlock --> Learn
```

![Figure 4.6a — Activity: reader opens an article, learns, and optionally buys.](figures/fig-4-6-1-reader-open-an-article-learn-and-optionally-buy.svg)

*Figure 4.6a — Activity: reader opens an article, learns, and optionally buys.*


### 4.6.2 Editor: author and publish an article

```mermaid
flowchart TD
    Open(["Open admin #/articles/new"]) --> Compose["Compose title + Editor.js blocks"]
    Compose --> Upload{"Image block?"}
    Upload -- "yes" --> UploadImg["POST /api/uploads/images/ → WebP URL"]
    Upload -- "no" --> Fields
    UploadImg --> Fields["Set category, tags, video, pricing"]
    Fields --> Validate{"Title and body present?"}
    Validate -- "no" --> Compose
    Validate -- "yes" --> Save["POST/PATCH /api/articles/"]
    Save --> Publish{"is_published?"}
    Publish -- "no" --> Draft(["Saved as draft"])
    Publish -- "yes" --> Signals["post_save enqueues reindex"]
    Signals --> Index["Background: chunk + embed into Pinecone"]
    Publish -- "quiz needed" --> Generate["POST .../quiz/generate/"]
    Generate --> Review["Review/edit questions in dialog"]
    Review --> Activate["Activate questions"]
```

![Figure 4.6b — Activity: editor authors, uploads, publishes and generates a quiz.](figures/fig-4-6-2-editor-author-and-publish-an-article.svg)

*Figure 4.6b — Activity: editor authors, uploads, publishes and generates a quiz.*


---

## 4.7 Sequence Diagrams

### 4.7.1 Sign-in, JWT verification and session heartbeat

```mermaid
sequenceDiagram
    actor Reader
    participant FE as frontend (auth.js / auth-state.js)
    participant SB as Supabase Auth
    participant API as Django + SupabaseJWTAuthentication
    participant DB as PostgreSQL

    Reader->>FE: Click "Continue with Google"
    FE->>SB: OAuth redirect
    SB-->>FE: Access token (ES256)
    FE->>API: GET /api/me/ (Authorization: Bearer …)
    API->>SB: GET /auth/v1/.well-known/jwks.json
    SB-->>API: Signing keys
    API->>API: Verify signature, aud=authenticated, iss
    API->>DB: Find/link User by sub or email
    DB-->>API: User row
    API-->>FE: Profile {id, email, username, display_name, is_admin}
    FE->>API: POST /api/auth/session/ (token's session_id)
    API->>DB: get_or_create UserSession, refresh last_seen_at
    API-->>FE: {created, logged_in_at, last_seen_at}
    Note over FE,API: Page load, tab focus and every 10 min repeat the ping
    FE->>API: POST /api/auth/session/logout/ before signOut
    API->>DB: stamp logged_out_at
```

![Figure 4.7a — Sequence: Google sign-in, JWKS verification and the session heartbeat.](figures/fig-4-7-1-sign-in-jwt-verification-and-session-heartbeat.svg)

*Figure 4.7a — Sequence: Google sign-in, JWKS verification and the session heartbeat.*


### 4.7.2 Streaming RAG question

```mermaid
sequenceDiagram
    actor Reader
    participant FE as frontend/js/chat.js
    participant Auth as SupabaseJWTAuthentication
    participant View as AskArticleStreamView
    participant Gate as can_read_article
    participant DB as PostgreSQL
    participant PC as Pinecone (articles)
    participant LLM as Gemini

    Reader->>FE: Ask a question
    FE->>Auth: POST /api/articles/{slug}/ask/stream/ (Bearer JWT)
    Auth->>Auth: Verify JWT, ban and active checks
    Auth-->>View: request.user
    View->>Gate: Access check
    Gate-->>View: allowed / 402
    View->>DB: get_or_create Conversation, save user Message, read last 6
    View->>PC: similarity search filtered by article_id
    PC-->>View: top chunks
    View->>LLM: tutor prompt + chunks + history
    LLM-->>View: first token (pulled before response starts)
    View-->>FE: 200 text/event-stream
    loop remaining tokens
        LLM-->>View: delta
        View-->>FE: data: {"type":"delta","text":"…"}
    end
    View->>DB: save complete assistant Message
    View-->>FE: data: {"type":"done","conversation":{…}}
```

![Figure 4.7b — Sequence: a streamed, article-scoped RAG answer.](figures/fig-4-7-2-streaming-rag-question.svg)

*Figure 4.7b — Sequence: a streamed, article-scoped RAG answer.*


### 4.7.3 Checkout and authoritative webhook

```mermaid
sequenceDiagram
    actor Reader
    participant FE as frontend/js/payments.js
    participant API as Payments API
    participant DB as PostgreSQL
    participant RZP as Razorpay

    Reader->>FE: Click Buy
    FE->>API: POST /api/payments/checkout/ {"slug"}
    API->>DB: create Purchase(status=created, amount_paise=price*100)
    API->>RZP: create order (amount, receipt, notes)
    RZP-->>API: order id
    API->>DB: store provider_order_id
    API-->>FE: 201 {order_id, key_id, amount, prefill}
    FE->>RZP: open checkout sheet
    RZP-->>FE: order_id, payment_id, signature
    FE->>API: POST /api/payments/verify/
    API->>API: verify HMAC + fetch payment (order, amount, captured)
    API->>DB: record_payment → status=paid
    API-->>FE: 200 {status:"paid", has_access:true}

    Note over RZP,API: Asynchronous, authoritative delivery
    RZP->>API: POST /api/payments/webhook/razorpay/ (raw body + signature + event id)
    API->>API: verify HMAC over request.body
    API->>DB: get_or_create PaymentEvent(event_id)
    API->>DB: apply payment.captured / payment.failed / refund.processed
    API-->>RZP: {"status":"ok" | "ignored" | "duplicate"}
```

![Figure 4.7c — Sequence: checkout, browser verification and the authoritative webhook.](figures/fig-4-7-3-checkout-and-authoritative-webhook.svg)

*Figure 4.7c — Sequence: checkout, browser verification and the authoritative webhook.*


---

## 4.8 Class Diagrams

### 4.8.1 Domain models and the reaction manager

```mermaid
classDiagram
    class User {
        +EmailField email
        +UUIDField supabase_uid
        +URLField avatar_url
        +CharField display_name
        +BooleanField is_banned
        +DateTimeField banned_at
        +CharField ban_reason
        +ban(reason) int
        +unban() User
    }

    class UserSession {
        +CharField session_key
        +GenericIPAddressField ip_address
        +CharField user_agent
        +DateTimeField logged_in_at
        +DateTimeField last_seen_at
        +DateTimeField logged_out_at
        +bool is_active
    }

    class Category {
        +CharField name
        +SlugField slug
    }

    class Tag {
        +CharField name
        +SlugField slug
        +ForeignKey category
    }

    class Article {
        +CharField title
        +SlugField slug
        +JSONField content
        +TextField excerpt
        +URLField featured_image
        +URLField video_url
        +BooleanField is_published
        +BooleanField is_featured
        +BooleanField is_paid
        +DecimalField price
        +PositiveIntegerField like_count
        +PositiveIntegerField dislike_count
        +PositiveIntegerField view_count
        +record_view() int
    }

    class ArticleTag {
        +ForeignKey article
        +ForeignKey tag
    }

    class CodeSnippet {
        +CharField language
        +TextField code
        +PositiveIntegerField order
    }

    class QuizQuestion {
        +TextField prompt
        +CharField option_a
        +CharField option_b
        +CharField option_c
        +CharField option_d
        +PositiveSmallIntegerField correct_option
        +TextField explanation
        +CharField difficulty
        +BooleanField is_active
        +CharField source
        +CharField ai_model
        +clean() void
        +option_text(index) str
    }

    class ArticleReactionManager {
        +set_reaction(article, user, value) str
        +recompute_reaction_counts() int
    }

    class ArticleReaction {
        +CharField value
        +DateTimeField created_at
        +DateTimeField updated_at
    }

    class Purchase {
        +CharField provider_order_id
        +CharField provider_payment_id
        +CharField contact
        +PositiveIntegerField amount_paise
        +CharField currency
        +CharField status
        +CharField receipt
        +record_payment(payment_id) bool
        +mark_refunded() bool
        +mark_failed() bool
    }

    class PaymentEvent {
        +CharField event_id
        +CharField event_type
        +JSONField payload
        +DateTimeField processed_at
    }

    class Conversation {
        +ForeignKey user
        +ForeignKey article
        +DateTimeField created_at
    }

    class Message {
        +CharField role
        +TextField content
        +DateTimeField created_at
    }

    User "1" --> "0..*" UserSession
    User "1" --> "0..*" Article
    User "1" --> "0..*" ArticleReaction
    User "1" --> "0..*" Purchase
    User "1" --> "0..*" Conversation
    Category "1" --> "0..*" Tag
    Category "1" --> "0..*" Article
    Article "1" --> "0..*" ArticleTag
    Tag "1" --> "0..*" ArticleTag
    Article "1" --> "0..*" CodeSnippet
    Article "1" --> "0..*" QuizQuestion
    Article "1" --> "0..*" ArticleReaction
    Article "1" --> "0..*" Purchase
    Article "1" --> "0..*" Conversation
    Conversation "1" --> "0..*" Message
    ArticleReaction --> ArticleReactionManager : managed by
```

![Figure 4.8a — Class diagram: domain models and the single reaction writer.](figures/fig-4-8-1-domain-models-and-the-reaction-manager.svg)

*Figure 4.8a — Class diagram: domain models and the single reaction writer.*


### 4.8.2 Services, views and serializers

```mermaid
classDiagram
    class SupabaseJWTAuthentication {
        +authenticate(request) User
        +authenticate_header(request) str
    }

    class AdminWriteOrReadAnyMixin {
        +ADMIN_ACTIONS tuple
        +get_permissions() list
    }

    class ArticleViewSet {
        +ADMIN_ACTIONS tuple
        +AUTHENTICATED_ACTIONS tuple
        +REVIEW_ACTIONS tuple
        +get_queryset()
        +get_serializer_class()
        +react()
        +view()
        +pdf()
        +quiz()
        +quiz_submit()
        +generate_quiz()
        +quiz_review()
        +quiz_review_question()
        +reindex()
        +slug_check()
    }

    class ArticleListSerializer
    class ArticleDetailSerializer {
        +to_representation(instance)
    }
    class ArticleWriteSerializer {
        +validate(attrs)
        +validate_content(value)
    }
    class QuizSubmissionSerializer
    class QuizQuestionAdminSerializer

    class can_read_article {
        <<service>>
    }
    class ingest_article {
        <<service>>
    }
    class answer_question {
        <<service>>
    }
    class stream_answer {
        <<service>>
    }
    class generate_quiz_questions {
        <<service>>
    }
    class render_article_pdf {
        <<service>>
    }

    AdminWriteOrReadAnyMixin <|-- ArticleViewSet
    ArticleViewSet --> ArticleListSerializer
    ArticleViewSet --> ArticleDetailSerializer
    ArticleViewSet --> ArticleWriteSerializer
    ArticleViewSet --> QuizSubmissionSerializer
    ArticleViewSet --> QuizQuestionAdminSerializer
    ArticleViewSet ..> can_read_article
    ArticleViewSet ..> ingest_article
    ArticleViewSet ..> generate_quiz_questions
    ArticleViewSet ..> render_article_pdf
    ArticleDetailSerializer ..> can_read_article
    SupabaseJWTAuthentication ..> ArticleViewSet : authenticates
```

![Figure 4.8b — Class diagram: viewset, serializers, permissions and service modules.](figures/fig-4-8-2-services-views-and-serializers.svg)

*Figure 4.8b — Class diagram: viewset, serializers, permissions and service modules.*


The visual split mirrors the code: models carry persistence and the two counter invariants; the viewset/mixins carry authorization; serializers carry the public/editor/paid shapes; the service modules carry provider and document work.
