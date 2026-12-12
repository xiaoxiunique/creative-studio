import type { Work } from '../../../server/types';
import { api } from '../api';

// Import only keys belonging to works returned by this Mac. A failed request is retried next launch.
export async function importReviews(works: Work[]) {
  for (const work of works) {
    for (const source of [...work.versions.map(v => String(v.n)), 'thread']) {
      const key = 'review:' + work.id + ':' + source;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      let turns;
      try { turns = JSON.parse(raw); } catch { turns = []; }
      if (Array.isArray(turns) && turns.length) {
        try { await api.post('/api/works/' + work.id + '/conversation/import', { source, turns }); }
        catch { continue; }
      }
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
    }
  }
}
