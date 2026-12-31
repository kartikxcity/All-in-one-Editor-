import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Cloud,
  Files,
  Folder,
  FolderPlus,
  HardDrive,
  Inbox,
  LogOut,
  Moon,
  Plus,
  ShieldCheck,
  Sun,
  Wrench,
} from 'lucide-react';
import { clsx } from 'clsx';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { Logo } from '../components/Logo';
import { ManageAccess } from '../components/ManageAccess';
import { formatBytes } from '../lib/format';

function ThemeButton({ className }: { className?: string }) {
  const { theme, toggleTheme } = useTheme();
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={clsx('icon-btn', className)}
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
    >
      {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
    </button>
  );
}

function Sidebar() {
  const { user, logout, isOwner } = useAuth();
  const { folders, stats } = useWorkspace();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const activeFolder = location.pathname === '/' ? searchParams.get('folder') || 'all' : '';

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <aside className="fixed inset-y-0 left-0 z-40 hidden w-[17.5rem] flex-col border-r border-line bg-surface lg:flex">
      <div className="flex items-center justify-between px-5 pb-4 pt-5">
        <Link to="/" className="rounded-xl" aria-label="All in One Editor home">
          <Logo />
        </Link>
      </div>

      <div className="scrollbar-slim flex-1 overflow-y-auto px-3.5 pb-4">
        <nav className="space-y-1" aria-label="Main">
          <Link
            to="/"
            className={clsx(
              'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors',
              location.pathname === '/' && activeFolder === 'all'
                ? 'bg-brand-soft text-brand'
                : 'text-muted hover:bg-ink/[0.05] hover:text-ink',
            )}
          >
            <Files className="h-[18px] w-[18px]" />
            All files
            {stats && (
              <span className="ml-auto rounded-md bg-ink/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-muted">
                {stats.total_files}
              </span>
            )}
          </Link>
          <NavLink
            to="/tools"
            className={({ isActive }) =>
              clsx(
                'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors',
                isActive ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-ink/[0.05] hover:text-ink',
              )
            }
          >
            <Wrench className="h-[18px] w-[18px]" />
            Tools
          </NavLink>
        </nav>

        <div className="mt-7 flex items-center justify-between px-3">
          <p className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-faint">Folders</p>
          <Link
            to="/?newfolder=1"
            className="grid h-7 w-7 place-items-center rounded-lg text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
            aria-label="New folder"
            title="New folder"
          >
            <FolderPlus className="h-4 w-4" />
          </Link>
        </div>

        <div className="mt-2 space-y-0.5">
          {folders.map((folder) => {
            const active = location.pathname === '/' && activeFolder === String(folder.id);
            return (
              <Link
                key={folder.id}
                to={`/?folder=${folder.id}`}
                className={clsx(
                  'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
                  active ? 'bg-ink/[0.06] font-semibold text-ink' : 'text-muted hover:bg-ink/[0.04] hover:text-ink',
                )}
              >
                <Folder className={clsx('h-4 w-4 shrink-0', active ? 'text-brand' : 'text-faint')} />
                <span className="truncate">{folder.name}</span>
                <span className="ml-auto text-[11px] font-semibold tabular-nums text-faint">{folder.file_count}</span>
              </Link>
            );
          })}
          {!folders.length && (
            <p className="px-3 py-2 text-xs leading-relaxed text-faint">
              No folders yet. Group papers, drafts and photos into folders.
            </p>
          )}
          <Link
            to="/?folder=root"
            className={clsx(
              'flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
              location.pathname === '/' && activeFolder === 'root'
                ? 'bg-ink/[0.06] font-semibold text-ink'
                : 'text-muted hover:bg-ink/[0.04] hover:text-ink',
            )}
          >
            <Inbox className={clsx('h-4 w-4', location.pathname === '/' && activeFolder === 'root' ? 'text-brand' : 'text-faint')} />
            Unfiled
          </Link>
        </div>
      </div>

      <div className="mx-3.5 mb-3 rounded-2xl border border-line bg-raised/80 p-3.5">
        <div className="flex items-center gap-2">
          {stats?.storage_backend === 'r2' ? (
            <Cloud className="h-4 w-4 text-brand" />
          ) : (
            <HardDrive className="h-4 w-4 text-brand" />
          )}
          <p className="text-xs font-bold text-ink">
            {stats?.storage_backend === 'r2' ? 'Cloudflare R2' : 'Local private storage'}
          </p>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          {stats
            ? `${formatBytes(stats.total_size)} across ${stats.total_files} ${stats.total_files === 1 ? 'file' : 'files'}`
            : 'Loading library…'}
        </p>
        <p className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-faint">
          <ShieldCheck className="h-3.5 w-3.5 text-brand" />
          Download links expire in {Math.max(1, Math.round((stats?.file_link_ttl_seconds || 300) / 60))} min
        </p>
      </div>

      {isOwner && <ManageAccess />}
      <div className="flex items-center gap-2 border-t border-line px-4 py-3.5">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand text-xs font-extrabold text-brand-fg">
          {(user || 'O').slice(0, 1).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-sm font-bold text-ink" title={user || undefined}>{user}</p>
          <p className="text-[11px] text-faint">{isOwner ? 'Owner' : 'Private library'}</p>
        </div>
        <ThemeButton className="h-9 w-9" />
        <button type="button" onClick={handleLogout} className="icon-btn h-9 w-9" aria-label="Lock workspace" title="Lock workspace">
          <LogOut className="h-[17px] w-[17px]" />
        </button>
      </div>
    </aside>
  );
}

function MobileChrome() {
  const { logout, isOwner } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <>
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface/90 px-4 py-2.5 backdrop-blur-xl lg:hidden">
        <Link to="/" aria-label="All in One Editor home">
          <Logo />
        </Link>
        <div className="flex items-center gap-0.5">
          {isOwner && <ManageAccess compact />}
          <ThemeButton />
          <button
            type="button"
            className="icon-btn"
            aria-label="Lock workspace"
            title="Lock workspace"
            onClick={async () => {
              await logout();
              navigate('/login', { replace: true });
            }}
          >
            <LogOut className="h-[18px] w-[18px]" />
          </button>
        </div>
      </header>

      <nav
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-3 items-end border-t border-line bg-surface/95 px-4 pb-[env(safe-area-inset-bottom)] pt-1.5 backdrop-blur-xl lg:hidden"
        aria-label="Mobile navigation"
      >
        <Link
          to="/"
          className={clsx(
            'flex h-12 flex-col items-center justify-center gap-1 rounded-xl text-[10.5px] font-bold transition-colors',
            location.pathname === '/' ? 'text-brand' : 'text-muted',
          )}
        >
          <Files className="h-5 w-5" />
          Files
        </Link>
        <div className="flex h-14 items-start justify-center">
          <Link
            to="/?upload=1"
            className="-mt-5 grid h-14 w-14 place-items-center rounded-2xl border-4 border-canvas bg-brand text-brand-fg shadow-lift transition-transform active:scale-95"
            aria-label="Upload files"
          >
            <Plus className="h-6 w-6" strokeWidth={2.4} />
          </Link>
        </div>
        <Link
          to="/tools"
          className={clsx(
            'flex h-12 flex-col items-center justify-center gap-1 rounded-xl text-[10.5px] font-bold transition-colors',
            location.pathname === '/tools' ? 'text-brand' : 'text-muted',
          )}
        >
          <Wrench className="h-5 w-5" />
          Tools
        </Link>
      </nav>
    </>
  );
}

export function AppShell() {
  return (
    <div className="min-h-dvh bg-canvas">
      <Sidebar />
      <div className="flex min-h-dvh flex-col lg:pl-[17.5rem]">
        <MobileChrome />
        <main className="flex-1 pb-28 lg:pb-10">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
