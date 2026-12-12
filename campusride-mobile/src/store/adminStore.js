// campusride-mobile/src/store/adminStore.js
import { useState, useCallback, useEffect } from 'react';
import { apiClient } from '../services/api';

let globalStats = null;
let globalLoading = false;
let globalError = null;
const listeners = new Set();

const notifyListeners = () => {
  listeners.forEach(fn => fn({ stats: globalStats, loading: globalLoading, error: globalError }));
};

export const fetchAdminStats = async () => {
  globalLoading = true;
  globalError = null;
  notifyListeners();
  try {
    const res = await apiClient.get('/admin/stats');
    globalStats = res.data;
    globalError = null;
    return globalStats;
  } catch (err) {
    console.warn('fetchAdminStats warning:', err.message);
    globalError = {
      message: err?.message || 'Unable to load admin dashboard statistics.',
      status: err?.status || null,
      code: err?.code || null,
    };
    return globalStats;
  } finally {
    globalLoading = false;
    notifyListeners();
  }
};

export function useAdminStore() {
  const [state, setState] = useState({ stats: globalStats, loading: globalLoading, error: globalError });

  useEffect(() => {
    listeners.add(setState);
    return () => {
      listeners.delete(setState);
    };
  }, []);

  const fetchStats = useCallback(async () => {
    return await fetchAdminStats();
  }, []);

  return {
    stats: state.stats,
    loading: state.loading,
    error: state.error,
    fetchStats,
  };
}
