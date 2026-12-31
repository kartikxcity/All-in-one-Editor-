import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchMe, loginWithPassword, logout as apiLogout } from '../lib/api';

interface AuthContextValue {
  user: string | null;
  loading: boolean;
  storageBackend: string;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageBackend, setStorageBackend] = useState('local');

  useEffect(() => {
    let active = true;
    fetchMe()
      .then((state) => {
        if (!active) return;
        setUser(state.authenticated ? state.username || 'owner' : null);
        setStorageBackend(state.storage_backend || 'local');
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('aio:unauthorized', onUnauthorized);
    return () => window.removeEventListener('aio:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (password: string) => {
    const result = await loginWithPassword(password);
    setUser(result.username || 'owner');
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiLogout();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, storageBackend, login, logout }),
    [user, loading, storageBackend, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
