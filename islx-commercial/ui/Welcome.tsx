import { useEffect, useRef, useState } from 'react';
import introFilm from './assets/skimpcode-intro.mp4';

/** Seconds into the 8 s film when Enter starts drawing in, while the wordmark finishes. */
const ENTER_AT_S = 3;

/** Launch screen for the studio window: the SkimpCode logo film (silent) with an Enter button into the app. */
export function Welcome({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const [ready, setReady] = useState(false); // Enter fades in once the logo has finished drawing
  const film = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = film.current;
    if (!v) return;
    // The intro plays silent.
    v.muted = true;
    void v.play().catch(() => setReady(true));
  }, []);

  const enter = () => {
    setLeaving(true);
    // First run: the walkthrough (IslxWorkspaceShell) opens at once, over the fading film, so Home never shows in between.
    window.dispatchEvent(new Event('skimp-welcome-done'));
    window.setTimeout(onDone, 500);
  };

  return (
    <div className="islx-welcome" data-phase="film" data-leaving={leaving || undefined} data-ready={ready || undefined} role="dialog" aria-modal="true" aria-label="Welcome to SkimpCode">
      <video ref={film} className="islx-welcome__film" src={introFilm} muted playsInline preload="auto" aria-hidden="true"
        onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= ENTER_AT_S) setReady(true); }}
        onEnded={() => setReady(true)} onError={() => setReady(true)} />
      <button type="button" className="islx-welcome__enter" autoFocus onClick={enter} aria-label="Enter SkimpCode">
        {/* Drawn like the film: a cyan outline that sketches itself in, with construction lines running past the corners. */}
        <svg className="islx-welcome__sketch" viewBox="0 0 220 64" preserveAspectRatio="none" aria-hidden="true">
          <path className="islx-welcome__guide" d="M-14 8H234M-14 56H234M10 -12V76M210 -12V76" />
          <path className="islx-welcome__stroke" pathLength={1} d="M10.5 8.5C70 7.2 150 9.4 209.5 8 211 26 209.2 40 210 56.2 150 57.4 70 55.6 10.2 56.4 9 40 11.2 24 10.5 8.5Z" />
          <path className="islx-welcome__stroke islx-welcome__stroke--echo" pathLength={1} d="M12 10.2C72 9 148 11 208 9.6 209.4 27 207.6 41 208.4 54.4 148 55.6 72 54 11.6 54.8 10.6 39 12.8 25 12 10.2Z" />
        </svg>
        <span className="islx-welcome__label">enter</span>
        <kbd className="islx-welcome__key" aria-hidden="true">↵</kbd>
      </button>
    </div>
  );
}
