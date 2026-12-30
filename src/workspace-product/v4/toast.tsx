import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { CopyButton, Icon } from './ui';

type Tone = 'ok' | 'error';

/** Long enough to read, and longer for an error, which has to be understood too. */
export const toastMs = (text: string, tone: Tone): number =>
  Math.min(20_000, tone === 'error' ? Math.max(8_000, text.length * 100) : Math.max(3_600, text.length * 65));

/** One message at a time, in the corner. It waits while the pointer or the keyboard is on it. `more` adds what helps with an error. */
export function useToast(more?: (text: string, toast: (message: string, tone?: Tone) => void) => ReactNode): [(message: string, tone?: Tone) => void, ReactElement | null] {
  const [shown, setShown] = useState<{ readonly text: string; readonly tone: Tone } | null>(null);
  const timer = useRef(0);
  const hold = () => window.clearTimeout(timer.current);
  const leaveIn = (ms: number) => { hold(); timer.current = window.setTimeout(() => setShown(null), ms); };
  const toast = useCallback((message: string, tone?: Tone) => {
    const inferred: Tone = tone ?? (/^(?:Could not|Not sent|Not remembered|Undo blocked|Effort not changed|Dictation failed|Failed|Error|Cannot|Unable)/i.test(message.trim()) ? 'error' : 'ok');
    setShown({ text: message, tone: inferred });
    leaveIn(toastMs(message, inferred));
  }, []);
  useEffect(() => hold, []);
  const bad = shown?.tone === 'error';
  return [toast, shown ? (
    <div className={`toast ${bad ? 'is-error' : ''}`} role={bad ? 'alert' : 'status'}
      onMouseEnter={hold} onMouseLeave={() => leaveIn(3_000)} onFocus={hold} onBlur={() => leaveIn(3_000)}>
      <Icon name={bad ? 'warning' : 'check'} />
      <span>{shown.text}</span>
      {bad ? <>
        {more?.(shown.text, toast)}
        <CopyButton className="toast-act" label="Copy message" text={() => shown.text} />
        <button type="button" className="toast-act" aria-label="Dismiss" title="Dismiss" onClick={() => { hold(); setShown(null); }}><Icon name="x" /></button>
      </> : null}
    </div>
  ) : null];
}
