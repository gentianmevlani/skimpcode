/**
 * Posting and reminders for the comms makers (owner, 2026-11-15), through the paths Morf already has: X, LinkedIn and
 * Reddit through Home's social bridge (shared/social-feeds.ts; main asks in its own dialog, showing the words, before
 * anything is published), and a reminder through the Mac's Reminders (main asks there too). Each only on the owner's
 * press, one at a time. A sample business never posts. Facebook and Instagram are not here yet.
 */
import type { NativeMacBridge } from '../../../shared/native-mac-api';
import { checkDraft, networkSpec, POST_LIMITS, type SocialBridge, type SocialDraft, type SocialNetwork, type SocialState } from '../../../shared/social-feeds';
import { sampleBusiness } from '../../answers/sample/mode';

/** The networks a campaign can post to now, in the order the owner sees them. */
export const POST_NETWORKS: readonly SocialNetwork[] = ['x', 'linkedin', 'reddit'];
export const COMING_LATER = 'Facebook and Instagram are coming later.';
export const SAMPLE_NOT_POSTED = 'This is a sample business, so nothing is posted. Open your own business to post for real.';
export const SAMPLE_NO_REMINDERS = 'This is a sample business, so SkimpCode adds no reminders for it.';

export type SocialHub = Pick<SocialBridge, 'status' | 'post' | 'connect'>;
export const socialHub = (): SocialHub | null => (typeof window === 'undefined' ? null : window.morfSocial ?? null);
export type ReminderHub = Pick<NativeMacBridge, 'createReminder'>;
export const reminderHub = (): ReminderHub | null => (typeof window === 'undefined' ? null : window.wholestackNativeMac ?? null);

export const networkName = (n: SocialNetwork): string => networkSpec(n).name;
/** The most characters a post on this network can have. */
export const postLimit = (n: SocialNetwork): number => (n === 'reddit' ? POST_LIMITS.reddit.text : POST_LIMITS[n].text);

/** Where each network stands for this owner: connected (posts work), or why not. */
export async function networkStates(hub: Pick<SocialHub, 'status'> | null): Promise<Readonly<Record<SocialNetwork, { readonly state: SocialState; readonly message?: string }>>> {
  const none = { state: 'unavailable' as const, message: 'Write and post it from the Social tab.' };
  const read = async (n: SocialNetwork) => {
    if (!hub) return none;
    try { const s = await hub.status(n); return { state: s.state, ...(s.message ? { message: s.message } : {}) }; } catch { return { state: 'unavailable' as const }; }
  };
  const [x, linkedin, reddit] = await Promise.all(POST_NETWORKS.map(read));
  return { x: x!, linkedin: linkedin!, reddit: reddit! };
}

/** What a network's state means to the owner, when it can't post. */
export function stateWords(n: SocialNetwork, s: { readonly state: SocialState; readonly message?: string }): string {
  if (s.state === 'connected') return 'Connected';
  if (s.state === 'needs-key') return 'Add your Composio key in Settings to connect it.';
  if (s.state === 'needs-setup') return s.message ?? `${networkName(n)} isn’t set up in Composio yet.`;
  if (s.state === 'not-connected') return 'Not connected';
  return s.message ?? `${networkName(n)} can’t be reached just now.`;
}

/** Text cut to fit a network, at a word, with an ellipsis when it had to be cut. */
export function fitTo(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

export type PostResult = { readonly ok: true; readonly url: string | null; readonly say: string } | { readonly ok: false; readonly say: string };

/**
 * The owner pressed Post on the words they see: main shows them again in its own dialog and publishes only on a yes. A
 * sample business never reaches the bridge.
 */
export async function postNow(hub: Pick<SocialHub, 'post'> | null, draft: SocialDraft, sample: boolean): Promise<PostResult> {
  if (sample || sampleBusiness() !== null) return { ok: false, say: SAMPLE_NOT_POSTED };
  if (!hub) return { ok: false, say: "Posting goes through SkimpCode's desktop app." };
  const problem = checkDraft(draft);
  if (problem) return { ok: false, say: problem };
  try {
    const res = await hub.post(draft);
    return res.ok ? { ok: true, url: res.value.url, say: `Posted to ${networkName(draft.network)}.` } : { ok: false, say: res.message };
  } catch {
    return { ok: false, say: `Nothing was posted to ${networkName(draft.network)}. Try again.` };
  }
}

/** The owner pressed Remind me: a reminder in the Mac's Reminders, after main asks. */
export async function remindMe(hub: ReminderHub | null, reminder: { readonly title: string; readonly body: string }, sample: boolean): Promise<{ readonly ok: boolean; readonly say: string }> {
  if (sample || sampleBusiness() !== null) return { ok: false, say: SAMPLE_NO_REMINDERS };
  if (!hub?.createReminder) return { ok: false, say: "Reminders go through SkimpCode's desktop app." };
  try {
    const res = await hub.createReminder({ title: reminder.title.slice(0, 480), body: reminder.body.slice(0, 9_000) });
    return res.ok ? { ok: true, say: `Added to Reminders: ${reminder.title}` } : { ok: false, say: res.error && !/denied|declin|cancel|confirmation/i.test(res.error) ? res.error : 'No reminder was added.' };
  } catch {
    return { ok: false, say: 'No reminder was added. Try again.' };
  }
}
