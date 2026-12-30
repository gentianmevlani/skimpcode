/**
 * The message the owner most likely sends next, read from the agent's last reply, offered as ghost
 * text in an empty composer (a tap of Shift takes it). Local and instant: no model call, nothing
 * leaves the Mac. Null when no guess is good enough to offer.
 *
 * The outcome replies matched here are the ones electron/workspace-quiet.ts writes; keep the two in step.
 */
// ponytail: phrase rules, not a model. Claude Haiku via the owner's CLI was ~2-4s when signed in; Codex took ~40s. Add a model pass behind this when a fast one is reliably available.

const flip = (s: string): string => s
  .replace(/\byours\b/gi, 'mine').replace(/\byour\b/gi, 'my').replace(/\byou\b/gi, 'me');

function lastSentence(text: string): string {
  const line = text.replace(/[*_`]+/g, '').trim().split(/\n+/).pop() ?? '';
  return line.split(/(?<=[.!?])\s+/).filter(Boolean).pop()?.trim() ?? '';
}

function fixFor(reason: string): string | null {
  const broke = /broke the project’s (.+?), which passed before/.exec(reason);
  if (broke) return `Try again without breaking the existing ${broke[1] === 'test' ? 'tests' : broke[1]}.`;
  if (/more tests fail than before/.test(reason)) return 'Try again without breaking the existing tests.';
  const unmet = /“(.+)” is not met yet/.exec(reason);
  if (unmet) return `Try again until “${unmet[1]}” works.`;
  if (/safety scan flagged/.test(reason)) return 'Try a simpler approach that doesn’t add risky code.';
  if (/isn’t allowed to change/.test(reason)) return 'Try again without touching protected files.';
  if (/app didn’t load/.test(reason)) return 'Try again, and make sure the app still loads.';
  if (/overlaps with other work/.test(reason)) return null; // the owner decides which work goes first
  return 'Try again.';
}

export function nextSuggestion(agentReply: string): string | null {
  const text = agentReply.trim();
  if (!text) return null;
  const failedChecks = /didn’t pass its checks, so it wasn’t applied: (.+?)\. Ask again/.exec(text);
  if (failedChecks) return fixFor(failedChecks[1]!);
  if (/stopped responding/.test(text)) return 'Try again with a smaller first step.';
  if (/^The agent finished without changing anything/.test(text)) return 'Go ahead and make the change.';
  if (/^Stopped\. Nothing was applied/.test(text)) return null;
  if (/^The (?:coding )?agent didn’?'?t finish|^The coding agent did not finish/.test(text)) return 'Try again.';
  if (/^Done\. Changed .+It’s waiting in Tasks/s.test(text)) return /Tests pass\./.test(text) ? null : 'Add tests for this change.';

  const offer = /^(?:(?:do you )?want me to|should I|shall I|would you like me to|I can also|I could also|if you(?:'|’)d like,? I can)\s+(.+?)[?.!]*$/i.exec(lastSentence(text));
  if (offer) return `Yes, ${flip(offer[1]!)}.`;
  return null;
}

/** The yes to an offer that ends a reply ("Want me to add a test?"), when a plain yes or no answers it. */
export function offeredYes(agentReply: string): string | null {
  const asked = lastSentence(agentReply);
  return /^(?:(?:do you )?want me to|shall I|would you like me to)\b.*\?$/i.test(asked) && !/\bor\b/i.test(asked) ? nextSuggestion(asked) : null;
}
