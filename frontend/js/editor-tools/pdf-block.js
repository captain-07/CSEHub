/**
 * Custom Editor.js block for an uploaded PDF attachment.
 *
 * Why a local tool instead of another CDN package: the only job is to upload to
 * our own API and store the returned URL plus display metadata in the article
 * document. The saved shape is
 *
 *   { file: { url, name, size }, caption }
 *
 * which `renderer.js#renderPdfBlock`, the paid-PDF export and the RAG ingestion
 * all read. The uploader is injected through `config.upload` by the admin panel
 * so this module has no dependency on `window`/`config.js` and can be imported
 * by the dependency-free Node checks in `.check-editor-tools.mjs`.
 *
 * No DOM access at import time.
 */

const TOOLBOX_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path d="M11.5 2.5H5.5A1.5 1.5 0 0 0 4 4v12a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 16V7l-4.5-4.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M11.5 2.5V7H16M7 11.5h6M7 14h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

function trim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Returns a normalised http(s) URL, or '' for anything unusable. */
export function safePdfUrl(candidate) {
  if (!candidate || typeof candidate !== 'string') return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    /* not an absolute URL */
  }
  return '';
}

/** Best-effort filename from a stored URL, for legacy/flat blocks with no name. */
export function fileNameFromUrl(candidate) {
  if (!candidate || typeof candidate !== 'string') return '';
  try {
    const segments = new URL(candidate).pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] || '';
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return '';
  }
}

/** Human-readable byte count; '' for missing/invalid size. */
export function formatPdfSize(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes >= 10 ? megabytes.toFixed(0) : megabytes.toFixed(1)} MB`;
}

/** Reads stored data (new nested shape or flat legacy shape) into editor state. */
export function normalizePdfBlockData(data) {
  const source = data && typeof data === 'object' ? data : {};
  const rawFile = source.file && typeof source.file === 'object' ? source.file : {};
  const url = trim(rawFile.url) || trim(source.url);
  const name = trim(rawFile.name) || trim(source.name) || fileNameFromUrl(url);
  const sizeValue = rawFile.size ?? source.size;
  const numericSize = Number(sizeValue);
  const size = Number.isFinite(numericSize) && numericSize > 0 ? numericSize : 0;
  return {
    url,
    name: name || (url ? 'document.pdf' : ''),
    size,
    caption: trim(source.caption),
  };
}

export class PdfBlockTool {
  static get toolbox() {
    return { title: 'PDF attachment', icon: TOOLBOX_ICON };
  }

  static get isReadOnlySupported() {
    return true;
  }

  constructor({ data, config, readOnly, block } = {}) {
    // Retained so unknown stored keys survive an edit; known keys are re-emitted.
    this.original = data && typeof data === 'object' ? { ...data } : {};
    this.normalized = normalizePdfBlockData(this.original);
    this.readOnly = Boolean(readOnly);
    this.config = config && typeof config === 'object' ? config : {};
    this.block = block || null;

    this.url = this.normalized.url;
    this.name = this.normalized.name;
    this.size = this.normalized.size;
    this.caption = this.normalized.caption;
    this.uploading = false;
    this.error = '';
    this.container = null;
    this.fileInput = null;
    this.captionInput = null;
  }

  render() {
    this.container = document.createElement('div');
    this.container.className = 'cdx-block cdx-pdf';
    this.paint();
    return this.container;
  }

  /** Rebuilds the block's DOM from current state using safe DOM methods. */
  paint() {
    const container = this.container;
    if (!container) return;

    container.replaceChildren();
    this.fileInput = null;
    this.captionInput = null;

    const header = document.createElement('div');
    header.className = 'cdx-pdf__label';
    header.textContent = 'PDF attachment';
    container.appendChild(header);

    if (this.url) {
      container.appendChild(this.cardElement());
    } else if (this.uploading) {
      container.appendChild(this.emptyElement('Uploading PDF…'));
    } else {
      container.appendChild(this.emptyElement('No PDF chosen yet.'));
    }

    if (this.url) {
      const field = document.createElement('label');
      field.className = 'cdx-pdf__field';
      const label = document.createElement('span');
      label.className = 'cdx-pdf__field-label';
      label.textContent = 'Caption';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cdx-pdf__caption';
      input.value = this.caption;
      input.placeholder = 'Optional caption shown under the attachment';
      input.readOnly = this.readOnly;
      input.addEventListener('input', () => {
        this.caption = input.value;
      });
      this.captionInput = input;
      field.append(label, input);
      container.appendChild(field);
    }

    if (this.error) {
      const error = document.createElement('div');
      error.className = 'cdx-pdf__error';
      error.setAttribute('role', 'alert');
      error.textContent = this.error;
      container.appendChild(error);
    }

    if (!this.readOnly) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/pdf,.pdf';
      input.hidden = true;
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        // Reset so choosing the same file again still fires `change`.
        input.value = '';
        if (file) this.uploadFile(file);
      });
      this.fileInput = input;
      container.appendChild(input);
    }
  }

  cardElement() {
    const card = document.createElement('div');
    card.className = 'cdx-pdf__card';

    const badge = document.createElement('span');
    badge.className = 'cdx-pdf__badge';
    badge.textContent = 'PDF';

    const info = document.createElement('div');
    info.className = 'cdx-pdf__info';

    const displayName = this.name || fileNameFromUrl(this.url) || 'document.pdf';
    const href = safePdfUrl(this.url);
    if (href) {
      const link = document.createElement('a');
      link.className = 'cdx-pdf__name';
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = displayName;
      info.appendChild(link);
    } else {
      const name = document.createElement('span');
      name.className = 'cdx-pdf__name';
      name.textContent = displayName;
      info.appendChild(name);
    }

    const size = formatPdfSize(this.size);
    const meta = document.createElement('span');
    meta.className = 'cdx-pdf__meta';
    meta.textContent = this.uploading ? 'Uploading replacement…' : (size ? `PDF · ${size}` : 'PDF');
    info.appendChild(meta);

    card.append(badge, info);

    if (!this.readOnly) {
      const actions = document.createElement('div');
      actions.className = 'cdx-pdf__actions';

      const replace = document.createElement('button');
      replace.type = 'button';
      replace.className = 'cdx-pdf__button';
      replace.textContent = 'Replace';
      replace.disabled = this.uploading;
      replace.addEventListener('click', () => this.fileInput?.click());

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'cdx-pdf__button';
      remove.textContent = 'Remove';
      remove.disabled = this.uploading;
      remove.addEventListener('click', () => {
        this.url = '';
        this.name = '';
        this.size = 0;
        this.caption = '';
        this.error = '';
        this.paint();
        this.notifyChange();
      });

      actions.append(replace, remove);
      card.appendChild(actions);
    }

    return card;
  }

  emptyElement(message) {
    const empty = document.createElement('div');
    empty.className = 'cdx-pdf__empty';

    const hint = document.createElement('span');
    hint.className = 'cdx-pdf__hint';
    hint.textContent = this.readOnly || this.uploading
      ? message
      : `${message} Choose a PDF (up to 10 MB).`;
    empty.appendChild(hint);

    if (!this.readOnly && !this.uploading) {
      const choose = document.createElement('button');
      choose.type = 'button';
      choose.className = 'cdx-pdf__button cdx-pdf__button--primary';
      choose.textContent = 'Choose PDF';
      choose.addEventListener('click', () => this.fileInput?.click());
      empty.appendChild(choose);
    }

    return empty;
  }

  async uploadFile(file) {
    if (this.readOnly) return;

    const upload = this.config.upload;
    if (typeof upload !== 'function') {
      this.error = 'Uploading PDFs is unavailable in this editor.';
      this.paint();
      return;
    }

    this.uploading = true;
    this.error = '';
    this.paint();

    try {
      const result = await upload(file);
      if (!this.container) return;
      const url = typeof result === 'string' ? result : result?.url;
      if (!url) throw new Error('The upload did not return a file URL.');

      this.url = url;
      const resultName = typeof result === 'object' && typeof result?.name === 'string'
        ? result.name.trim()
        : '';
      this.name = resultName || (file && file.name) || fileNameFromUrl(url) || 'document.pdf';
      const uploadedSize = typeof result === 'object' ? Number(result?.size) : NaN;
      this.size = Number.isFinite(uploadedSize) && uploadedSize > 0
        ? uploadedSize
        : (Number(file?.size) || 0);
    } catch (error) {
      this.error = error?.message || 'PDF upload failed.';
    } finally {
      this.uploading = false;
      if (this.container) {
        this.paint();
        this.notifyChange();
      }
    }
  }

  /** Marks the article dirty through the form and Editor.js, when available. */
  notifyChange() {
    if (typeof this.block?.dispatchChange === 'function') {
      try {
        this.block.dispatchChange();
      } catch {
        /* older Editor.js builds do not expose dispatchChange */
      }
    }
    if (typeof Event === 'function' && this.container) {
      this.container.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  save() {
    const caption = (this.captionInput ? this.captionInput.value : this.caption || '').trim();
    const { file: _oldFile, url: _flatUrl, name: _flatName, size: _flatSize, caption: _oldCaption, ...rest } = this.original;
    return {
      ...rest,
      file: {
        url: this.url,
        name: this.name || fileNameFromUrl(this.url),
        size: Number(this.size) || 0,
      },
      caption,
    };
  }

  destroy() {
    this.container = null;
    this.fileInput = null;
    this.captionInput = null;
  }
}
