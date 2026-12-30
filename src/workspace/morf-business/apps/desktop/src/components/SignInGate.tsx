import { useState } from 'react';

import type { AuthState } from '../../shared/hub-api';
import { useDesktopAuth } from '../hooks/useDesktopAuth';
import { Spinner } from './ui';
import { MorfFigure } from '../onboarding/MorfFigure';

interface SignInGateProps {
  auth: AuthState;
  /** Re-probe the session (the gate's "I signed in" / retry). */
  onRecheck: () => Promise<void>;
  preview: boolean;
  /** The browser preview has no web view: this simulates the sign-in completing. */
  onPreviewSignIn?: () => void;
  /** Opens sign-in in the browser; `signUp` opens the site's sign-up page (Create account). */
  onOpenSignIn?: (options?: { signUp?: boolean }) => void;
}

/**
 * Shown once, under the web sign-in page that fills the overlay below the top
 * bar. In Electron the main process hides the overlay the moment the session
 * exists; this panel is what shows while the probe is checking, when the
 * origin cannot be reached, and in the browser preview where there is no overlay.
 */
export function SignInGate({ auth, onRecheck, preview, onPreviewSignIn, onOpenSignIn }: SignInGateProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Which one the owner chose, so "Open the browser again" reopens the same page (sign-up or sign-in).
  const [signUp, setSignUp] = useState(false);
  const open = (choice: boolean) => { setSignUp(choice); onOpenSignIn?.(choice ? { signUp: true } : {}); };
  const recheck = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRecheck();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check your session. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const checking = auth.status === 'checking';
  const desktopAuth = useDesktopAuth();
  const waiting = desktopAuth?.status === 'pending' ? desktopAuth.pending : null;
  const host = siteHost(auth.origin);
  return (
    <div className="gate" role="region" aria-label="Sign in">
      <div className="gate__card gate__card--sign-in">
        {/* The same living SkimpCode as the onboarding, not a still picture (owner, 2026-11-14: onboarding should feel premium). */}
        <div className="gate__morf gate__morf--live" aria-hidden="true"><MorfFigure /></div>
        {/* Sign-in comes before anything else, so this is the first screen a new owner sees (owner, 2026-11-15). */}
        <h1 className="gate__title" aria-live="polite">{checking ? 'Checking your session…' : 'Welcome to SkimpCode'}</h1>
        <p className="gate__body">
          {checking
            ? 'Restoring your session on this Mac.'
            : preview
              ? 'In the desktop app the sign-in page opens in your browser. The browser preview has no app to return to, so this simulates it.'
              : waiting
                ? 'Your browser opened the sign-in page. Finish there, then come back: this screen moves on by itself.'
                : 'Create your account or sign in to start. It opens in your browser, where your password stays, and keeps your business on this Mac and your iPhone.'}
        </p>
        {checking || !waiting ? null : (
          <p className="gate__status" aria-live="polite">
            <span className="gate__pulse" aria-hidden="true" />
            Waiting for {host}: enter this code there and choose Authorize.
          </p>
        )}
        {waiting ? <SignInCode code={waiting.userCode} /> : null}
        {error || auth.error || desktopAuth?.error ? (
          <p className="gate__error" role="alert">
            {error ?? auth.error ?? desktopAuth?.error}
          </p>
        ) : null}
        <div className="gate__actions">
          {preview && onPreviewSignIn ? (
            <button type="button" className="btn btn--primary" onClick={onPreviewSignIn} disabled={checking}>
              Simulate sign-in
            </button>
          ) : onOpenSignIn && waiting ? (
            <button type="button" className="btn btn--primary" onClick={() => open(signUp)} disabled={checking}>Open the browser again</button>
          ) : onOpenSignIn ? (
            <>
              <button type="button" className="btn btn--primary" data-gate="create-account" onClick={() => open(true)} disabled={checking}>Create account</button>
              <button type="button" className="btn" data-gate="sign-in" onClick={() => open(false)} disabled={checking}>Sign in</button>
            </>
          ) : null}
          {/* The screen moves on by itself once the browser authorizes; checking by hand is only a quiet fallback. */}
          <button type="button" className="gate__quiet" onClick={() => void recheck()} disabled={busy || checking}>
            {busy || checking ? <Spinner label="Checking the session" /> : null}
            {busy || checking ? 'Checking…' : error || auth.error ? 'Try again' : 'Already signed in? Check again'}
          </button>
        </div>
        {checking ? null : (
          <p className="gate__help">
            Nothing opened? Choose the button again. If the code is refused, it has expired: choosing the button gives a new one.
          </p>
        )}
      </div>
    </div>
  );
}

/** The site's name as the owner knows it ("trymorf.com"); a broken origin reads as "the Morf site". */
function siteHost(origin: string): string {
  try {
    return new URL(origin).host || 'the SkimpCode site';
  } catch {
    return 'the SkimpCode site';
  }
}

/**
 * The same code as one line, for a Sign in button with no room for the card (a row in Connected apps, a Settings row).
 * It draws nothing until a sign-in is waiting in the browser, so it can sit beside the button from the start.
 */
export function SignInCodeLine({ className }: { className?: string }) {
  const auth = useDesktopAuth();
  const code = auth?.status === 'pending' ? auth.pending?.userCode : null;
  if (!code) return null;
  return (
    <span className={className} role="status" data-testid="desktop-auth-code-line">
      Your browser is asking for a code: <strong className="mono">{code}</strong>
    </span>
  );
}

/**
 * The device code the browser page asks for, large enough to read across the room, with a copy button. The same piece
 * shows on every sign-in screen (the canvas, the window's gate and the intro), so the owner is never asked for a code
 * Morf did not show.
 */
export function SignInCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => setCopied(true), () => undefined);
  };
  return (
    <div className="gate__code" data-testid="desktop-auth-code">
      <span className="gate__code-label">Your code</span>
      <strong className="gate__code-value mono" aria-live="polite">{code}</strong>
      <button type="button" className="gate__code-copy" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      <span className="gate__code-hint">Nothing signs in until it matches.</span>
    </div>
  );
}

interface LockScreenProps {
  auth: AuthState;
  onUnlock: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

/** A remembered session waits here until Touch ID matches. The prompt opens on its own; this button retries it. */
export function LockScreen({ auth, onUnlock, onSignOut }: LockScreenProps) {
  const [busy, setBusy] = useState<'unlock' | 'sign-out' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: 'unlock' | 'sign-out') => {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      await (action === 'unlock' ? onUnlock() : onSignOut());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete this action. Try again.');
    } finally {
      setBusy(null);
    }
  };
  const who = auth.user?.email ?? auth.user?.name ?? null;
  return (
    <div className="gate" role="region" aria-label="Locked">
      <div className="gate__card">
        <div className="gate__brand">
          <img className="gate__mark" src="./assets/zeta-mark-256.png" width={22} height={22} alt="" draggable={false} />
          <span>SkimpCode</span>
        </div>
        <h1 className="gate__title">Locked</h1>
        <p className="gate__body">
          {who ? `Signed in as ${who}. ` : ''}Touch the sensor to open SkimpCode. The app locks again when your Mac locks or sleeps.
        </p>
        {error ? <p className="gate__error" role="alert">{error}</p> : null}
        <div className="gate__actions">
          <button type="button" className="btn btn--primary" onClick={() => void run('unlock')} disabled={Boolean(busy)}>
            {busy === 'unlock' ? <Spinner label="Waiting for Touch ID" /> : null}
            {busy === 'unlock' ? 'Waiting for Touch ID…' : 'Unlock with Touch ID'}
          </button>
          <button type="button" className="btn btn--secondary" onClick={() => void run('sign-out')} disabled={Boolean(busy)}>
            {busy === 'sign-out' ? <Spinner label="Signing out" /> : null}
            {busy === 'sign-out' ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </div>
    </div>
  );
}
