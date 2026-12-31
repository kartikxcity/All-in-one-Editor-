import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Eye,
  EyeOff,
  FileImage,
  FileText,
  FileType2,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { ApiError } from '../lib/api';
import { BrandMark } from '../components/Logo';
import { Spinner } from '../components/Spinner';

export function LoginPage() {
  const { login, user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const from = (location.state as { from?: string } | null)?.from || '/';

  useEffect(() => {
    if (user) navigate(from, { replace: true });
  }, [user, from, navigate]);

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 250);
    return () => window.clearTimeout(timer);
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!password) {
      setError('Enter your password to continue.');
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await login(password);
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not sign in. Try again.');
      setPassword('');
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative min-h-dvh bg-canvas lg:grid lg:grid-cols-[1.08fr_0.92fr]">
      {/* Editorial brand panel */}
      <section className="relative isolate flex min-h-[15rem] flex-col justify-between overflow-hidden bg-[#0e3a31] px-6 pb-10 pt-6 text-[#f5f0e4] sm:px-10 lg:min-h-dvh lg:px-14 lg:py-10">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage: 'radial-gradient(#f5f0e4 0.9px, transparent 0.9px)',
            backgroundSize: '22px 22px',
          }}
        />
        <div className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-[#e8a85a]/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-40 -left-24 h-[28rem] w-[28rem] rounded-full bg-[#3bb396]/20 blur-3xl" />

        <div className="relative flex items-center justify-between">
          <div className="flex items-center gap-3">
            <BrandMark className="h-9 w-9 rounded-xl shadow-lg" />
            <div className="leading-none">
              <p className="text-[15px] font-extrabold tracking-[-0.02em] text-[#fbf7ee]">All in One</p>
              <p className="mt-1 text-[9.5px] font-bold uppercase tracking-[0.26em] text-[#a8c9be]">Editor</p>
            </div>
          </div>
          <span className="hidden items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[#c6ded6] sm:inline-flex">
            <Lock className="h-3 w-3" /> Private
          </span>
        </div>

        <div className="relative mt-10 max-w-xl lg:mt-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-[#e8a85a]">Your personal studio</p>
          <h1 className="mt-4 font-display text-[2.5rem] font-medium leading-[1.02] tracking-[-0.025em] text-[#fbf7ee] sm:text-6xl lg:text-[4.2rem]">
            Every file.
            <br />
            One <em className="font-light italic text-[#f0c890]">quiet</em> place.
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-relaxed text-[#b9d3ca]">
            Write, annotate, crop and convert — documents, PDFs, images and notes, all in one private
            workspace that only you can open.
          </p>
        </div>

        {/* Floating stack of file cards */}
        <div className="relative mt-10 hidden h-44 max-w-xl select-none sm:block lg:mt-0">
          <div className="absolute bottom-2 left-2 flex w-60 -rotate-[7deg] items-center gap-3 rounded-2xl border border-white/10 bg-[#17493f]/90 p-3.5 shadow-2xl backdrop-blur">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#fbe5df] text-[#b5472a]">
              <FileText className="h-5 w-5" />
            </span>
            <span>
              <span className="block text-sm font-bold text-[#f5f0e4]">research-paper.pdf</span>
              <span className="text-[11px] text-[#9ebdb3]">Highlight · sign · split</span>
            </span>
          </div>
          <div className="absolute bottom-14 left-36 flex w-60 rotate-[4deg] items-center gap-3 rounded-2xl border border-white/10 bg-[#f7f2e8] p-3.5 text-[#1c2a25] shadow-2xl lg:left-44">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#e3ecfa] text-[#2d5ea8]">
              <FileType2 className="h-5 w-5" />
            </span>
            <span>
              <span className="block text-sm font-bold">thesis-draft.docx</span>
              <span className="text-[11px] text-[#6f7b75]">Autosaved just now</span>
            </span>
          </div>
          <div className="absolute bottom-1 left-[19rem] hidden w-56 rotate-[9deg] items-center gap-3 rounded-2xl border border-white/10 bg-[#1b5146]/95 p-3.5 shadow-2xl backdrop-blur xl:flex">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#dff0e9] text-[#176b5b]">
              <FileImage className="h-5 w-5" />
            </span>
            <span>
              <span className="block text-sm font-bold text-[#f5f0e4]">poster-final.png</span>
              <span className="text-[11px] text-[#9ebdb3]">Cropped & edited</span>
            </span>
          </div>
        </div>

        <div className="relative mt-10 hidden items-center gap-2 text-xs text-[#9ebdb3] lg:flex">
          <ShieldCheck className="h-4 w-4 text-[#7fc9b4]" />
          One account. No sign-up. Every download link expires automatically.
        </div>
      </section>

      {/* Login panel */}
      <section className="relative flex items-center justify-center px-5 py-10 sm:px-10 lg:min-h-dvh lg:py-14">
        <button
          type="button"
          onClick={toggleTheme}
          className="icon-btn absolute right-4 top-4 sm:right-6 sm:top-6"
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
        >
          {theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
        </button>

        <div className="w-full max-w-sm animate-slide-up">
          <div className="mb-8">
            <span className="inline-flex items-center gap-2 rounded-full bg-brand-soft px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-brand">
              <Lock className="h-3 w-3" /> Owner access
            </span>
            <h2 className="mt-5 font-display text-[2.35rem] font-semibold leading-[1.08] tracking-[-0.02em] text-ink">
              Welcome back.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              Enter your password to unlock your library, editors and tools.
            </p>
          </div>

          <form onSubmit={handleSubmit} noValidate>
            <label htmlFor="password" className="label">
              Password
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <input
                ref={inputRef}
                id="password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError('');
                }}
                autoComplete="current-password"
                placeholder="Your private password"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'login-error' : undefined}
                className={`field h-12 rounded-2xl pl-10 pr-12 text-[15px] ${
                  error ? 'border-clay focus:border-clay focus:ring-clay/20' : ''
                }`}
                disabled={submitting}
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-xl text-muted transition-colors hover:bg-ink/5 hover:text-ink"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {error && (
              <p
                id="login-error"
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-xl bg-clay-soft px-3 py-2.5 text-[13px] font-medium leading-snug text-clay"
              >
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-clay" />
                {error}
              </p>
            )}

            <button type="submit" className="btn-primary mt-5 h-12 w-full rounded-2xl text-[15px]" disabled={submitting}>
              {submitting ? (
                <>
                  <Spinner className="h-4 w-4 text-brand-fg" /> Unlocking…
                </>
              ) : (
                <>
                  Unlock workspace <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-8 flex items-start gap-2.5 border-t border-line pt-5 text-xs leading-relaxed text-muted">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <p>
              There is no sign-up. This workspace has a single account, files are stored privately and download
              links expire shortly after they are created.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
