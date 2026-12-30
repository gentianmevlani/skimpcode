/**
 * What the owner says they are into during the onboarding interview (owner, 2026-11-09: onboarding as an interview, so
 * the desktop comes up looking right and connected). Each interest brings cards: `left` into the column of small cards,
 * `under` below the main card. Pure data, shared by the interview's panel and the first arrangement of the board.
 */
export type CardRow = readonly [kind: string, rows: number];

export interface InterestDef {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly left: readonly CardRow[];
  readonly under: readonly CardRow[];
}

export const INTERESTS: readonly InterestDef[] = [
  { id: 'money', label: 'Payments', hint: 'Stripe revenue and payments', left: [['feed-stripe', 1.6]], under: [] },
  { id: 'visitors', label: 'Website visitors', hint: 'PostHog traffic and top pages', left: [], under: [['feed-posthog', 2]] },
  { id: 'mail', label: 'Email', hint: 'Every inbox in one card', left: [], under: [['email', 2.4]] },
  { id: 'messages', label: 'Texts and Slack', hint: 'Twilio messages and Slack channels', left: [['feed-twilio', 1.2]], under: [['feed-slack', 1.6]] },
  { id: 'mac', label: 'A tidy Mac', hint: 'Room taken by clutter, and your screenshots', left: [['tidy-up', 1.4]], under: [['card-deck', 2]] },
];

export const isInterest = (v: unknown): v is string => INTERESTS.some((i) => i.id === v);

/** Only the interests that exist, once each. */
export const cleanInterests = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter(isInterest))] : []);

/**
 * The two stacks the first desktop is built from. Each side takes its cards from the chosen interests, in the list's
 * order; a side no interest touches keeps `defaults`, so a few picks never leave the desktop bare.
 */
export function interestColumns(ids: readonly string[], defaults: { left: readonly CardRow[]; under: readonly CardRow[] }): { left: readonly CardRow[]; under: readonly CardRow[] } {
  const chosen = INTERESTS.filter((i) => ids.includes(i.id));
  const left = chosen.flatMap((i) => i.left);
  const under = chosen.flatMap((i) => i.under);
  return { left: left.length ? left : defaults.left, under: under.length ? under : defaults.under };
}
