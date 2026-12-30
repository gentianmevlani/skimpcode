/** When the chat turns to going live, the prompt box offers the deploy panel. Nothing is sent until the person presses it there. */
import { useState } from 'react';
import { Icon } from './ui';

const WORDS = /(?<!(?:\b(?:not|never|without)|n['’]t)\s(?:\w+\s)?)\b(?:(?:re)?deploy(?:s|ed|ing|ment)?|go(?:es|ing)? live|(?:put|get|ship|push|release|launch) (?:it|this|that|(?:my|the|our) \w+) (?:online|live|to prod(?:uction)?)|(?:host|publish) (?:it|this|(?:my|the|our) (?:app|site|website|project|page)))\b/i;
export const asksToDeploy = (words: string): boolean => WORDS.test(words);

export function DeployOffer({ words, project, open }: { readonly words: string; readonly project: string; open(): void }) {
  const [done, setDone] = useState('');
  // Answered once per wish: more typing in the same one does not bring it back, a new one does.
  if (!asksToDeploy(words)) { if (done) setDone(''); return null; }
  if (done && words.startsWith(done)) return null;
  return (
    <div className="v4-plan-bar" role="status" data-testid="deploy-offer">
      <span className="v4-plan-bar-label"><b>Ready to go online?</b> Put {project} on your own Railway account.</span>
      <button type="button" className="btn small primary" data-testid="deploy-open" onClick={() => { setDone(words); open(); }}>Set it up</button>
      <button type="button" className="icon-btn" aria-label="Not now" title="Not now" onClick={() => setDone(words)}><Icon name="x" /></button>
    </div>
  );
}
