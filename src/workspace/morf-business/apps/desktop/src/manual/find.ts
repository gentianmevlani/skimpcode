/**
 * Find the manual entry a question is about, by its words: title and text, lightly stemmed, filler ignored. Three
 * answers only: one confident entry, several to pick from, or none. A question counts only when most of what it names
 * is in the entry, so "where is the Henderson order" does not land on an entry called "Special orders".
 */
import type { Entry } from './entries';

export const NOBODY_SAID = 'Nobody has told SkimpCode that yet. Ask the owner, then say it to SkimpCode so it’s kept.';

export type Found =
  | { readonly kind: 'one'; readonly entry: Entry }
  | { readonly kind: 'several'; readonly entries: readonly Entry[] }
  | { readonly kind: 'none'; readonly say: string };

const FILLER = new Set(('a an the is are was were be am do does did done doing i we you me my our us they them it its that this those these there here ' +
  'how what whats where wheres who when which why should can could would will to of in on at for with and or if so then please just ' +
  'about need know tell show get go going want like some any one have has had not no yes also too very much many today now ' +
  'morf hey hi someone staff owner routine procedure process steps checklist').split(/\s+/));

// A few ways of saying the same thing; kept small on purpose.
const SAME: Readonly<Record<string, string>> = { shut: 'clos', shutdown: 'clos', closedown: 'clos', lockup: 'clos', spare: 'spar', extra: 'spar', backup: 'spar' };

export function stem(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (/(?:ss|x|ch|sh)es$/.test(w) && w.length > 4) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && /([^aeiou0-9])\1$/.test(w)) w = w.slice(0, -1);
  return SAME[w] ?? w;
}

/** The words a text is about: stemmed, no filler. */
export function contentWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().replace(/[’']/g, '').split(/[^a-z0-9]+/)) {
    if (!raw || FILLER.has(raw)) continue;
    const s = stem(raw);
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

interface Scored { readonly entry: Entry; readonly score: number }

function score(entry: Entry, asked: readonly string[]): number {
  const inTitle = new Set(contentWords(entry.title));
  const inText = new Set(contentWords(entry.steps.join(' ')));
  let hits = 0, titleHits = 0, score = 0;
  for (const w of asked) {
    if (inTitle.has(w)) { hits++; titleHits++; score += 3; }
    else if (inText.has(w)) { hits++; score += 1; }
  }
  if (!hits || hits / asked.length < 0.6) return 0;
  // Words only in the steps need to be at least two, or the entry is a coincidence.
  if (!titleHits && hits < 2) return 0;
  return score;
}

export function findEntry(question: string, entries: readonly Entry[]): Found {
  const asked = contentWords(question);
  const none: Found = { kind: 'none', say: NOBODY_SAID };
  if (!asked.length) return none;
  const ranked: Scored[] = entries.map((entry) => ({ entry, score: score(entry, asked) })).filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  if (!ranked.length) return none;
  const [top, next] = ranked;
  if (!next || top!.score >= next.score * 1.5) return { kind: 'one', entry: top!.entry };
  return { kind: 'several', entries: ranked.filter((s) => s.score * 1.5 > top!.score).map((s) => s.entry) };
}
