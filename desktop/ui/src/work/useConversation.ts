import { useEffect, useState } from 'react';
import type { Conversation } from '../../../server/types';
import { api } from '../api';
import { jobFor, useStudio } from '../store';

export function useConversation(id: string) {
  const job = jobFor(useStudio().jobs, id);
  const [turns, setTurns] = useState<Conversation['turns']>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    api.get<Conversation>('/api/works/' + id + '/conversation')
      .then(data => { if (live) setTurns(data.turns); })
      .catch(e => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [id, job?.finishedAt]);
  return { job, turns, error, setError, loading };
}
