import { useEffect, useState } from 'react';
import { api } from '../api';

export type Catalog = { defaultVoice: string; notice?: string; voices: { id: string; title: string; summary: string }[] };

export function useVoiceCatalog() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState('');
  useEffect(() => {
    api.get<Catalog>('/api/motion').then(setCatalog).catch(e => setError(e.message));
  }, []);
  return { catalog, error };
}
