import { expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { api } from '../src/api';
import { importReviews } from '../src/work/importReviews';
import type { Work } from '../../server/types';

test('import version and thread caches once, retaining failed imports and unrelated keys', async () => {
  const win = new Window();
  const storage = win.localStorage;
  const raw = JSON.stringify([{ message: '开头', reply: '很好' }]);
  for (const key of ['review:w:1', 'review:w:thread', 'review:other:1']) storage.setItem(key, raw);
  storage.setItem('review:w:2', 'bad json');
  const works = [{ id: 'w', versions: [{ n: 1 }, { n: 2 }] }] as Work[];
  const post = spyOn(api, 'post').mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  try {
    await importReviews(works);
    expect(post).toHaveBeenCalledWith('/api/works/w/conversation/import', { source: 'thread', turns: JSON.parse(raw) });
    expect(storage.getItem('review:w:thread')).toBeNull();
    expect(storage.getItem('review:w:1')).toBe(raw);
    await importReviews(works);
    await importReviews(works);
    expect(storage.getItem('review:w:1')).toBeNull();
    expect(storage.getItem('review:other:1')).toBe(raw);
    expect(post).toHaveBeenCalledTimes(3);
  } finally {
    post.mockRestore();
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    win.close();
  }
});
