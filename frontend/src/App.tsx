import { Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { WorkspaceProvider } from './context/WorkspaceContext';
import { AppShell } from './layout/AppShell';
import { FilesPage } from './pages/FilesPage';
import { ToolsPage } from './pages/ToolsPage';
import { LoginPage } from './pages/LoginPage';
import { DocEditorPage } from './pages/DocEditorPage';
import { ImageEditorPage } from './pages/ImageEditorPage';
import { PdfEditorPage } from './pages/PdfEditorPage';
import { BrandMark } from './components/Logo';
import { PageLoader } from './components/Spinner';

function SplashScreen() {
  return (
    <div className="grid min-h-dvh place-items-center bg-canvas px-4">
      <div className="flex flex-col items-center gap-5">
        <BrandMark className="h-12 w-12 rounded-2xl shadow-lift" />
        <PageLoader label="Opening your workspace…" />
      </div>
    </div>
  );
}

/** Gate for every private route: sends signed-out visitors to /login and remembers where they were going. */
function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <SplashScreen />;
  if (!user) {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from: from === '/' ? '/' : from }} />;
  }
  return (
    <WorkspaceProvider>
      <Outlet />
    </WorkspaceProvider>
  );
}

/** Sends users who are already signed in away from /login. */
function LoginRoute() {
  const { user, loading } = useAuth();
  if (loading) return <SplashScreen />;
  if (user) return <Navigate to="/" replace />;
  return <LoginPage />;
}

/** Dispatches /edit/:kind/:id to the editor that matches the file kind. */
function EditRoute() {
  const { kind } = useParams();
  if (kind === 'doc') return <DocEditorPage />;
  if (kind === 'pdf') return <PdfEditorPage />;
  if (kind === 'image') return <ImageEditorPage />;
  return <Navigate to="/" replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />

      <Route element={<RequireAuth />}>
        <Route path="/edit/:kind/:id" element={<EditRoute />} />
        <Route element={<AppShell />}>
          <Route index element={<FilesPage />} />
          <Route path="/tools" element={<ToolsPage />} />
        </Route>
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
