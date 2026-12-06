// Project file picker (DESIGN.md §3.2, §10 Task B): lists project .d2 files,
// filters them, and hosts the "paste D2" entry. Paths are plain text.

import { MAX_SOURCE_CHARS, PICKER_MAX_DEPTH, PICKER_MAX_FILES } from '@shared/constants';

/** Path segments hidden by default: any dot-directory (`.scratch`, `.git`, …) or `node_modules`. */
function isExcludedPath(file: string): boolean {
  const segments = file.split('/');
  // The final segment is the file name; only directory segments are filtered.
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (seg === undefined) continue;
    if (seg === 'node_modules') return true;
    if (seg.length > 0 && seg.startsWith('.')) return true;
  }
  return false;
}

export interface FilePickerDeps {
  list(opts?: { maxDepth?: number; maxFiles?: number }): Promise<{ files: string[]; truncated: boolean }>;
  onOpen(file: string): void;
  onOpenSource(source: string, title?: string): void;
}

export interface FilePicker {
  el: HTMLElement;
  refresh(): Promise<void>;
  setActive(file?: string): void;
  setBusy(busy: boolean): void;
  focus(): void;
  focusPaste(): void;
}

export function createFilePicker(doc: Document, deps: FilePickerDeps): FilePicker {
  const el = doc.createElement('div');
  el.className = 'd2-picker';

  const head = doc.createElement('div');
  head.className = 'd2-picker-head';
  const heading = doc.createElement('h2');
  heading.className = 'd2-picker-title';
  heading.textContent = 'Project files';
  const refreshBtn = doc.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'd2-btn d2-btn-quiet';
  refreshBtn.textContent = 'Refresh';
  refreshBtn.title = 'Reload the .d2 file list';
  head.append(heading, refreshBtn);

  const search = doc.createElement('input');
  search.type = 'search';
  search.className = 'd2-input d2-picker-search';
  search.placeholder = 'Filter .d2 files';
  search.setAttribute('aria-label', 'Filter .d2 files');

  const status = doc.createElement('p');
  status.className = 'd2-picker-status';
  status.setAttribute('role', 'status');

  const list = doc.createElement('ul');
  list.className = 'd2-picker-list';
  list.setAttribute('aria-label', 'Project D2 files');

  const truncated = doc.createElement('p');
  truncated.className = 'd2-picker-truncated';
  truncated.hidden = true;
  truncated.textContent = 'File list truncated; narrow the project or raise the limit.';

  const paste = doc.createElement('div');
  paste.className = 'd2-paste';
  const pasteLabel = doc.createElement('label');
  pasteLabel.className = 'd2-paste-label';
  pasteLabel.textContent = 'Paste D2 source';
  const pasteInput = doc.createElement('textarea');
  pasteInput.className = 'd2-input d2-paste-input';
  pasteInput.rows = 5;
  pasteInput.spellcheck = false;
  pasteInput.maxLength = MAX_SOURCE_CHARS;
  pasteInput.setAttribute('aria-label', 'Paste D2 source');
  const pasteBtn = doc.createElement('button');
  pasteBtn.type = 'button';
  pasteBtn.className = 'd2-btn';
  pasteBtn.textContent = 'Render pasted D2';
  pasteLabel.htmlFor = 'd2-paste-input';
  pasteInput.id = 'd2-paste-input';
  paste.append(pasteLabel, pasteInput, pasteBtn);

  el.append(head, search, status, list, truncated, paste);

  let files: string[] = [];
  let active: string | undefined;

  const renderList = (): void => {
    const query = search.value.trim().toLowerCase();
    // Defense in depth: never show .d2 files inside hidden dot-directories or node_modules,
    // regardless of what the backend returned.
    const visible = files.filter((f) => !isExcludedPath(f));
    const shown = query === '' ? visible : visible.filter((f) => f.toLowerCase().includes(query));
    list.replaceChildren();
    for (const file of shown) {
      const item = doc.createElement('li');
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'd2-file-btn';
      btn.textContent = file;
      btn.title = file;
      if (file === active) {
        btn.classList.add('d2-file-active');
        btn.setAttribute('aria-current', 'true');
      }
      btn.addEventListener('click', () => deps.onOpen(file));
      item.appendChild(btn);
      list.appendChild(item);
    }
    if (shown.length === 0) {
      const item = doc.createElement('li');
      item.className = 'd2-picker-empty';
      item.textContent = visible.length === 0 ? 'No .d2 files found.' : 'No files match the filter.';
      list.appendChild(item);
    }
  };

  const refresh = async (): Promise<void> => {
    status.textContent = 'Loading…';
    try {
      const result = await deps.list({ maxDepth: PICKER_MAX_DEPTH, maxFiles: PICKER_MAX_FILES });
      files = Array.isArray(result.files) ? result.files.slice() : [];
      truncated.hidden = result.truncated !== true;
      status.textContent = files.length === 0 ? 'No .d2 files in this project.' : `${files.length} file${files.length === 1 ? '' : 's'}`;
      renderList();
    } catch (err) {
      files = [];
      truncated.hidden = true;
      renderList();
      status.textContent = `Could not list files: ${err instanceof Error ? err.message : String(err)}`;
    }
  };

  search.addEventListener('input', renderList);
  refreshBtn.addEventListener('click', () => { void refresh(); });
  pasteBtn.addEventListener('click', () => {
    const source = pasteInput.value;
    if (source.trim() === '') {
      pasteInput.focus();
      return;
    }
    deps.onOpenSource(source, 'Pasted D2');
    pasteInput.value = '';
  });

  return {
    el,
    refresh,
    setActive(file?: string): void {
      active = file;
      renderList();
    },
    setBusy(busy: boolean): void {
      el.classList.toggle('d2-busy', busy);
      refreshBtn.disabled = busy;
    },
    focus: () => search.focus(),
    focusPaste: () => pasteInput.focus(),
  };
}
