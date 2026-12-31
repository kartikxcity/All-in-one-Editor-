import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';

type GoogleConfig = { client_id: string; nonce: string };
interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential: string }) => void;
  }): void;
  renderButton(element: HTMLElement, options: Record<string, string | number>): void;
}

let loading: Promise<GoogleIdentity> | undefined;

function loadGoogle() {
  if (!loading) {
    loading = new Promise<GoogleIdentity>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.onload = () => {
        const sdk = (window as Window & { google?: { accounts: { id: GoogleIdentity } } }).google;
        if (sdk?.accounts?.id) resolve(sdk.accounts.id);
        else reject(new Error('Google sign-in unavailable'));
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }
  return loading;
}

export function GoogleSignIn({ onCredential }: { onCredential: (credential: string) => void }) {
  const button = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('Loading Google sign-in…');

  useEffect(() => {
    let active = true;
    async function start() {
      const config = await api.get<GoogleConfig>('/api/auth/google/');
      if (!active) return;
      const google = await loadGoogle();
      if (!active || !button.current) return;
      google.initialize({
        client_id: config.client_id,
        nonce: config.nonce,
        callback: ({ credential }) => { if (active) onCredential(credential); },
      });
      google.renderButton(button.current, {
        type: 'standard', theme: 'outline', size: 'large', shape: 'pill',
        width: Math.min(384, button.current.parentElement?.clientWidth || 320),
      });
      setMessage('');
    }
    // Skip the discarded first mount in development StrictMode.
    const timer = window.setTimeout(() => start().catch((error) => {
      if (active) setMessage(error instanceof ApiError && error.status === 503
        ? 'Google sign-in has not been configured. Contact the owner.'
        : 'Google sign-in is unavailable. Refresh the page to try again.');
    }), 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [onCredential]);

  return (
    <>
      {message && <p role="status" className="rounded-xl bg-raised px-4 py-3 text-sm text-muted">{message}</p>}
      <div className="flex justify-center" ref={button} />
    </>
  );
}
