# CSE Hub — Project Documentation Index

This `docs/` folder is a **grounded, low-token reference** for writing the CSE Hub project report. Every path, model, field, endpoint, environment variable, and dependency here was read from the repository (`backend/`, `frontend/`, root config files), not inferred from the report template.

Report structure covered: **Chapters 1–8**, an adapted **List of Figures** built from CSE Hub's real screens, and **Appendices A–D**.

---

## Documentation Map

| File | Report Coverage | What It Contains |
| :--- | :--- | :--- |
| [`01-overview-and-requirements.md`](./01-overview-and-requirements.md) | **Chapters 1, 2, 3** | Background, problem statement, objectives, scope, advantages; existing platforms & gap analysis; proposed system, modules, functional/non-functional requirements, feasibility. |
| [`02-architecture-and-diagrams.md`](./02-architecture-and-diagrams.md) | **Chapter 4** | Real repository tree, three-tier architecture, and Mermaid ER, DFD Level 0/1, use case, activity, sequence, and class diagrams — each with a rendered SVG in [`figures/`](./figures/) beside its source. |
| [`03-database-and-api.md`](./03-database-and-api.md) | **Database Design + Chapter 5** | Data dictionary for all 13 models (fields, types, constraints, indexes), frontend/backend implementation notes, auth & authorization flow, full REST API catalogue. |
| [`04-testing-and-release.md`](./04-testing-and-release.md) | **Chapters 6, 7, 8 + Appendices A–D** | Test inventory and sample cases, the recorded backend result (524 tests, `OK`), the six frontend invariant checks including the one that currently fails, manual QA checklist, deployment/release, objectives-vs-evidence, conclusion/limitations/roadmap, adapted List of Figures & Tables, dependencies, environment matrix, route index, request/response samples. |

---

## Low-Token Retrieval Guide

Open **only** the file(s) below for the section being drafted:

| Report Section | Open |
| :--- | :--- |
| Title, abstract, Ch. 1 (Introduction) | `01-overview-and-requirements.md` |
| Ch. 2 (Literature review, comparison, gaps) | `01-overview-and-requirements.md` |
| Ch. 3 (Proposed system, requirements, feasibility) | `01-overview-and-requirements.md` |
| Ch. 4 (Architecture, ER/DFD/use-case/activity/sequence/class diagrams) | `02-architecture-and-diagrams.md` |
| Database design / data dictionary | `03-database-and-api.md` (pair with the ER diagram in `02-architecture-and-diagrams.md`) |
| Ch. 5 (Frontend, backend, auth, API endpoints) | `03-database-and-api.md` |
| Ch. 6 (Testing, test cases, results) | `04-testing-and-release.md` |
| Ch. 7 + List of Figures (results, UI walkthrough) | `04-testing-and-release.md` |
| Ch. 8 (Conclusion, limitations, future scope) | `04-testing-and-release.md` |
| Appendices A–D (dependencies, setup/env, route index, samples) | `04-testing-and-release.md` |

---

## Grounding Conventions Used in These Files

- **Implemented** means present in the current repository and enforced by code.
- **`[Planned / Not Yet Implemented in Repo]`** marks anything the report template expects that the repository does not contain (for example, an interactive judge, comments, subscription tiers). Do not describe those as existing features.
- **Removed legacy scope:** the `problems` app (`Problem`, `TestCase`, `Submission`) no longer exists in `backend/apps/`; migrations and the directory were removed. It is excluded from all feature and diagram descriptions.
- **Frontend has no build step and no test runner.** Its invariants are checked by root-level, dependency-free Node scripts (`.check-*.mjs`), documented in `04-testing-and-release.md`.
- Model/table names follow Django's default `app_label_modelname` convention (`users_user`, `articles_article`, …). The API routes and field names are copied from `urls.py` / `serializers.py` / `models.py`.

---

## Quick Facts

| Item | Value in Repository |
| :--- | :--- |
| Backend | Django 6.0.3, DRF 3.16.0, Python 3.12 (`.python-version`) |
| Frontend | Static HTML + CSS + ES modules; no bundler, no npm |
| Database | PostgreSQL in deployment/Docker (`psycopg` v3); SQLite `:memory:` automatically under `manage.py test` when `TEST_DATABASE_URL` is unset |
| Auth | Supabase Auth (Google OAuth) + ES256 JWKS verification in `apps/users/authentication.py` |
| Apps | `apps/articles`, `apps/users`, `apps/payments`, `apps/chatbot` |
| Models | 13 (`User`, `UserSession`, `Category`, `Tag`, `Article`, `ArticleTag`, `CodeSnippet`, `QuizQuestion`, `ArticleReaction`, `Purchase`, `PaymentEvent`, `Conversation`, `Message`) |
| Pages | 7 public/admin pages + `404.html` |
| Test suite | 524 backend tests across 17 test files / 76 classes — last full run `OK` in 572.134 s on SQLite `:memory:` |
| Frontend checks | 6 Node scripts; 5 pass, `.check-assets.mjs` fails on `.skeleton-title` and `.card-likes` (no CSS rule) |
| Diagrams | 12 rendered figures in `docs/figures/` (SVG + PNG), generated from the Mermaid source in `docs/02` |
| API docs | `/api/schema/`, `/api/docs/` (Swagger), `/api/redoc/` |
| Liveness | `/healthz/` (outside `/api/`) |
