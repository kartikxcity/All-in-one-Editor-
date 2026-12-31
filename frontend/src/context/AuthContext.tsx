import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchMe, loginWithGoogle, logout as apiLogout } from '../lib/api';

interface AuthContextValue {
  user: string | null;
  loading: boolean;
  storageBackend: string;
  isOwner: boolean;
  googleLogin: (credential: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<string | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [storageBackend, setStorageBackend] = useState('local');

  useEffect(() => {
    let active = true;
    fetchMe()
      .then((state) => {
        if (!active) return;
        setUser(state.authenticated ? state.username : null);
        setIsOwner(state.is_owner);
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

  const googleLogin = useCallback(async (credential: string) => {
    const result = await loginWithGoogle(credential);
    setUser(result.username);
    setIsOwner(result.is_owner);
    setStorageBackend(result.storage_backend);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiLogout();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, storageBackend, isOwner, googleLogin, logout }),
    [user, loading, storageBackend, isOwner, googleLogin, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
