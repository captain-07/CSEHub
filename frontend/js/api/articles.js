import { apiFetch, ApiError } from '../api.js';

function toQuery(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, value);
    }
  });
  const serialized = query.toString();
  return serialized ? `?${serialized}` : '';
}

/** Normalises DRF's paginated envelope and a bare array into one shape. */
export function normalizePage(payload) {
  if (Array.isArray(payload)) {
    return { results: payload, count: payload.length, next: null, previous: null };
  }
  return {
    results: Array.isArray(payload?.results) ? payload.results : [],
    count: Number.isFinite(payload?.count) ? payload.count : 0,
    next: payload?.next ?? null,
    previous: payload?.previous ?? null,
  };
}

/* ---------------------------------------------------------------- articles */

export function getArticles(filters, options) {
  return apiFetch(`/articles/${toQuery(filters)}`, options);
}

export function getArticle(id, options) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/`, options);
}

/**
 * The PDF edition of a paid article, as a Blob.
 *
 * The server re-checks the purchase on every request, so this can fail with a
 * 402 even when the page said `has_access` a minute ago. `responseType` is what
 * makes `apiFetch` hand back the file instead of trying to JSON-parse it.
 */
export function getArticlePdf(id, options = {}) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/pdf/`, {
    responseType: 'blob',
    ...options,
  });
}

export function createArticle(payload) {
  return apiFetch('/articles/', { method: 'POST', body: payload });
}

export function updateArticle(id, payload) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/`, { method: 'PATCH', body: payload });
}

export function deleteArticle(id) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/`, { method: 'DELETE' });
}

/* ----------------------------------------------------------------- uploads */

/**
 * Cloudinary's free plan is the tightest ceiling in play and the one the
 * deployed app runs against, so the client refuses anything larger instead of
 * spending a slow upload only to be told the same thing. The backend's
 * `STORAGE_MAX_UPLOAD_BYTES` remains the authority; this is a courtesy check.
 */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Uploads an image for an Editor.js image block and resolves to its public URL.
 *
 * The file goes to the backend rather than being inlined as a base64 data URI:
 * article content is stored verbatim in a JSONField and also fed to the RAG
 * pipeline, so embedding binary payloads would bloat both. The browser never
 * sees a storage credential.
 */
export async function uploadImage(file) {
  if (file?.size > MAX_IMAGE_BYTES) {
    throw new ApiError(
      `That image is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Images must be 10 MB or smaller.`,
      0,
    );
  }

  const form = new FormData();
  form.append('file', file);

  // An upload is legitimately slower than an API read, so it gets its own
  // ceiling rather than the 20s default in apiFetch.
  const payload = await apiFetch('/uploads/images/', { method: 'POST', body: form, timeout: 120_000 });
  return payload?.url || '';
}

/**
 * Uploads a PDF attachment for an Editor.js PDF block.
 *
 * Resolves to `{ url, name, size }`: the reader-facing card shows the filename
 * the editor chose and the stored byte count, while the URL is what the block
 * persists and `renderer.js` links to. The browser still never receives a
 * storage credential.
 */
const MAX_PDF_BYTES = 10 * 1024 * 1024;

export async function uploadPdf(file) {
  if (!file) {
    throw new ApiError('Choose a PDF file to upload.', 0);
  }
  const looksPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if (!looksPdf) {
    throw new ApiError('Only PDF files can be uploaded.', 0);
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new ApiError(
      `That PDF is ${(file.size / (1024 * 1024)).toFixed(1)} MB. PDF files must be 10 MB or smaller.`,
      0,
    );
  }

  const form = new FormData();
  form.append('file', file);
  const payload = await apiFetch('/uploads/pdfs/', { method: 'POST', body: form, timeout: 120_000 });
  return {
    url: payload?.url || '',
    name: file.name || payload?.name || 'document.pdf',
    size: Number(payload?.size) || Number(file.size) || 0,
  };
}

/**
 * Pushes an article's content into the vector store for the AI assistant.
 *
 * Embedding every chunk and writing the vectors is slower than an ordinary API
 * call, so this gets its own ceiling instead of the 30 s default. Without it a
 * large article looks like a frozen button.
 */
export function reindexArticle(id) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/reindex/`, {
    method: 'POST',
    timeout: 120_000,
  });
}

/**
 * Asks the backend to draft quiz questions from the saved article.
 *
 * Generation is slower than an ordinary API call because it waits on Gemini,
 * so it gets a 60-second ceiling. The backend stores the drafts inactive unless
 * `activate` is explicitly true, and `replace` removes only AI-generated rows.
 */
export function generateArticleQuiz(id, { count = 5, replace = false, activate = false } = {}) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/quiz/generate/`, {
    method: 'POST',
    body: { count, replace, activate },
    timeout: 60_000,
  });
}

/* ---------------------------------------------------------------- reactions */

/**
 * Records the signed-in reader's verdict on an article.
 *
 * `value` is the state being asked for — 'like', 'dislike', or 'none' to
 * withdraw the reaction — rather than a toggle. That makes the call idempotent:
 * a retry after a dropped response lands on the same verdict instead of
 * flipping it back. It also lets the UI clear the reaction by clicking the
 * button that is already active.
 *
 * Resolves to `{ value, like_count, dislike_count }`, so the caller can settle
 * its buttons without re-fetching the article.
 */
export function reactToArticle(id, value) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/react/`, {
    method: 'POST',
    body: { value },
  });
}

/* -------------------------------------------------------------------- views */

/**
 * Records one read of an article and resolves to `{ view_count }`.
 *
 * A POST rather than a side effect of `getArticle`: that request also serves the
 * admin editor, so counting on it would tally an editor's own previews as
 * traffic, and a GET that writes is a surprise for every other consumer.
 *
 * The server does not deduplicate. The caller is responsible for sending this
 * once per reader session — see `recordViewOnce` in article.js — so this is a
 * counter, not an audit log.
 */
export function recordArticleView(id) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/view/`, { method: 'POST' });
}

/* --------------------------------------------------------------------- quiz */

/**
 * Fetches up to five randomly ordered questions for an article.
 *
 * The payload deliberately contains no answer key. Each retake calls this again,
 * so both the question order and the option order change.
 */
export function getArticleQuiz(id) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/quiz/`);
}

/**
 * Grades an attempt without storing it.
 *
 * Resolves to `{ score, total, percent, results }`, where each result carries
 * the chosen option, the correct option and an optional explanation. Nothing
 * is written server-side, so this can be called as often as the reader likes.
 */
export function submitArticleQuiz(id, answers) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/quiz/submit/`, {
    method: 'POST',
    body: { answers },
  });
}

/**
 * Fetches the editor-side question bank, inactive drafts and answer keys
 * included.
 *
 * Admin-only on the backend and author-scoped, because this is the one quiz
 * response that carries `correct_option` before a reader has answered.
 */
export function getQuizReview(id) {
  return apiFetch(`/articles/${encodeURIComponent(id)}/quiz/review/`);
}

/** Edits one question in the review panel. */
export function updateQuizQuestion(id, questionId, payload) {
  return apiFetch(
    `/articles/${encodeURIComponent(id)}/quiz/review/${encodeURIComponent(questionId)}/`,
    { method: 'PATCH', body: payload },
  );
}

/** Removes one question from an article's bank. */
export function deleteQuizQuestion(id, questionId) {
  return apiFetch(
    `/articles/${encodeURIComponent(id)}/quiz/review/${encodeURIComponent(questionId)}/`,
    { method: 'DELETE' },
  );
}

/**
 * Follows DRF's `next` links and concatenates every page.
 *
 * Used only where a complete collection is genuinely needed (admin statistics,
 * category counts). The bound stops a malformed or cyclic `next` from looping
 * forever.
 */
export async function getAllPages(path, options) {
  const firstPage = await apiFetch(path, options);
  if (Array.isArray(firstPage)) return firstPage;

  const results = [...normalizePage(firstPage).results];
  let next = firstPage?.next ?? null;
  let guard = 0;

  while (next && guard < 50) {
    const page = await apiFetch(next, options);
    results.push(...normalizePage(page).results);
    next = page?.next ?? null;
    guard += 1;
  }
  return results;
}

/* --------------------------------------------------- categories and tags */

export function getCategories(options) {
  return getAllPages('/categories/', options);
}

export function getTags(options) {
  return getAllPages('/tags/', options);
}

export function createCategory(payload) {
  return apiFetch('/categories/', { method: 'POST', body: payload });
}

export function deleteCategory(id) {
  return apiFetch(`/categories/${encodeURIComponent(id)}/`, { method: 'DELETE' });
}

export function createTag(payload) {
  return apiFetch('/tags/', { method: 'POST', body: payload });
}

export function deleteTag(id) {
  return apiFetch(`/tags/${encodeURIComponent(id)}/`, { method: 'DELETE' });
}