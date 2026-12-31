import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getStats, listFolders } from '../lib/api';
import type { Folder, WorkspaceStats } from '../lib/types';

interface WorkspaceContextValue {
  folders: Folder[];
  stats: WorkspaceStats | null;
  foldersLoading: boolean;
  refreshFolders: () => Promise<void>;
  refreshStats: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [stats, setStats] = useState<WorkspaceStats | null>(null);
  const [foldersLoading, setFoldersLoading] = useState(true);

  const refreshFolders = useCallback(async () => {
    try {
      setFolders(await listFolders());
    } catch {
      // Auth and network errors are surfaced by the calling page; keep last known folders.
    } finally {
      setFoldersLoading(false);
    }
  }, []);

  const refreshStats = useCallback(async () => {
    try {
      setStats(await getStats());
    } catch {
      // Keep last known stats.
    }
  }, []);

  const refreshWorkspace = useCallback(async () => {
    await Promise.all([refreshFolders(), refreshStats()]);
  }, [refreshFolders, refreshStats]);

  useEffect(() => {
    void refreshWorkspace();
  }, [refreshWorkspace]);

  const value = useMemo(
    () => ({ folders, stats, foldersLoading, refreshFolders, refreshStats, refreshWorkspace }),
    [folders, stats, foldersLoading, refreshFolders, refreshStats, refreshWorkspace],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}
