import { describe, expect, it } from 'vitest';
import { createFilePicker } from './file-picker';

function make(listFiles: string[]): { picker: ReturnType<typeof createFilePicker>; opened: string[] } {
  const opened: string[] = [];
  const picker = createFilePicker(document, {
    list: async () => ({ files: listFiles, truncated: false }),
    onOpen: (f) => opened.push(f),
    onOpenSource: () => undefined,
  });
  document.body.appendChild(picker.el);
  return { picker, opened };
}

describe('file picker: project file list', () => {
  it('excludes files under dot-directories and node_modules by default', async () => {
    const { picker } = make([
      'a.d2',
      'docs/b.d2',
      '.scratch/hidden.d2',
      '.scratch/nested/deep.d2',
      '.git/y.d2',
      'node_modules/pkg/x.d2',
      'docs/node_modules/y.d2',
      'docs/.cache/z.d2',
    ]);
    await picker.refresh();
    const names = [...picker.el.querySelectorAll('.d2-file-btn')].map((b) => b.textContent);
    expect(names).toEqual(['a.d2', 'docs/b.d2']);
  });

  it('filtering keeps dot-directory files hidden', async () => {
    const { picker } = make(['a.d2', '.scratch/a.d2']);
    await picker.refresh();
    const search = picker.el.querySelector('input.d2-picker-search') as HTMLInputElement;
    search.value = 'scratch';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const names = [...picker.el.querySelectorAll('.d2-file-btn')].map((b) => b.textContent);
    expect(names).toEqual([]);
  });
});
