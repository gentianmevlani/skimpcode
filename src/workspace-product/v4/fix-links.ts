import { useEffect, useRef, useState } from 'react';
import { islxDesktop } from './desktop';

/**
 * skimpcode://fix links, such as "Fix in SkimpCode" on a pull request. Anyone can write one, so its request only waits
 * in the message box: the owner reads it and sends it.
 */
export function useFixLinks(on: boolean, ready: boolean, draft: (prompt: string) => void): void {
  const [prompt, setPrompt] = useState('');
  const latest = useRef(draft);
  latest.current = draft;
  useEffect(() => {
    if (!on) return undefined;
    const desk = islxDesktop();
    const take = (link: unknown) => {
      const text = (link as { readonly prompt?: unknown } | null)?.prompt;
      if (typeof text === 'string' && text) setPrompt(text);
    };
    void desk?.takeDeepLinkFix?.().then(take, () => undefined);
    return desk?.onDeepLinkFix?.(take);
  }, [on]);
  useEffect(() => {
    if (!prompt || !ready) return;
    setPrompt('');
    latest.current(prompt);
  }, [prompt, ready]);
}
