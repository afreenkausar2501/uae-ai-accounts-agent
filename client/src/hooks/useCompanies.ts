import { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api';
import { Company } from '../types';

export function useCompanies() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<{ companies: Company[] }>('/modules/data-entry/companies');
      setCompanies(res.data.companies);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { companies, loading, refresh };
}
