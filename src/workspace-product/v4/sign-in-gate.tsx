/* The login page between the intro film's Enter and the app, in the film's hand. */
import { useEffect, useRef, useState } from 'react';
import type { CloudAccountView } from '../../../shared/skimpcode-cloud';
import { cloudAccount, islxDesktop, useCloudAccount } from './desktop';
import './introduction.css';

/** The intro film's hand: a cyan pencil outline that sketches itself in over construction lines running past the corners.
 * It hugs the box's edges, so it stays on the edge however big the box is stretched. */
export function Sketch() {
  return <svg className="ow__sketch" viewBox="0 0 220 64" preserveAspectRatio="none" aria-hidden="true">
    <path className="ow__guide" d="M-14 1.5H234M-14 62.5H234M1.5 -12V76M218.5 -12V76" />
    <path className="ow__stroke" pathLength={1} d="M1.5 1.8C70 0.6 150 2.6 218.4 1.2 219.6 22 218.2 42 218.8 62.4 150 63.6 70 61.8 1.2 62.6 0.4 42 2 22 1.5 1.8Z" />
    <path className="ow__stroke ow__stroke--echo" pathLength={1} d="M3.4 3.6C72 2.6 148 4.4 216.6 3.2 217.6 24 216.2 40 216.8 60.6 148 61.6 72 60 3 60.8 2.4 40 4 24 3.4 3.6Z" />
  </svg>;
}

/** The practice seat (`preview`) is not a sign-in. A run that may not reach the service cannot sign in, so it is let through. */
export function loginState(view: CloudAccountView | null): 'checking' | 'in' | 'out' {
  if (!view) return 'checking';
  if (view.canSignIn === false) return 'in';
  return view.signedIn && view.mode !== 'preview' ? 'in' : 'out';
}

/** Outside the desktop app there is no account to sign in to. */
export function useLogin(): 'checking' | 'in' | 'out' {
  const view = useCloudAccount();
  return islxDesktop()?.cloudAccount ? loginState(view) : 'in';
}

export function SignInGate() {
  const view = useCloudAccount();
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const code = view?.userCode;
  const checking = !view;
  // The button takes the focus itself, so Enter goes on from the film's Enter.
  useEffect(() => { if (checking || code) title.current?.focus(); }, [checking, code]);

  const act = async (type: 'signIn' | 'signOut') => {
    setBusy(true);
    setFailed(false);
    setTried(type === 'signIn');
    try { await cloudAccount({ type }); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const trouble = failed ? 'Could not reach SkimpCode. Check your internet connection and try again.'
    : busy ? undefined : (tried ? view?.error : undefined) ?? (code ? undefined : view?.notice);

  return <div className="sk-setup">
    <div className={`ow ow--login ${checking ? 'ow--checking' : ''}`} data-testid="sign-in-gate">
      <div className="ow__backdrop" aria-hidden="true"><span className="ow__glow" /></div>
      <main className="ow__login">
        <h1 className="ow__headline" ref={title} tabIndex={-1}>{checking ? 'One moment.' : code ? 'Finish in your browser.' : 'Sign in.'}</h1>
        {checking ? <p className="ow__lede" role="status">Checking your sign-in…</p>
          : code ? <>
            <p className="ow__lede" role="status">The page should show this code. The app opens by itself once you finish there.</p>
            <p className="ow__code">{code}</p>
            <div className="ow__pair">
              <button type="button" className="ow__back" data-testid="gate-again" disabled={busy} onClick={() => void act('signIn')}><Sketch />Open browser again</button>
              <button type="button" className="ow__back" data-testid="gate-cancel" disabled={busy} onClick={() => void act('signOut')}><Sketch />Cancel sign-in</button>
            </div>
          </> : <>
            <p className="ow__lede">Use Google, GitHub or a code sent to your email. There is no password. SkimpCode is free. Only Agent SKIM1.0 needs a paid seat. It runs on your own Claude Code, Codex or Antigravity subscription.</p>
            <button type="button" className="ow__go" data-testid="gate-signin" autoFocus disabled={busy} onClick={() => void act('signIn')}><Sketch />{busy ? 'opening…' : 'sign in'}<kbd aria-hidden="true">↵</kbd></button>
            <p className="ow__fine">Opens your browser. Need help? <a href="mailto:support@skimpcode.com" target="_blank" rel="noreferrer">support@skimpcode.com</a></p>
          </>}
        {trouble ? <p className="ow__trouble" role="alert">{trouble}</p> : null}
      </main>
    </div>
  </div>;
}
