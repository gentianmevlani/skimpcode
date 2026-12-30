/**
 * Morf domain terminology and phonetic compound normalizer.
 *
 * Speech-to-text models (Whisper, Deepgram, Apple Dictation) frequently split
 * domain brand names and technical terms into separate dictionary words (e.g.
 * "whole stack" instead of "Morf", "ship gate" instead of "ShipGate").
 *
 * This normalizer reconciles split audio tokens into canonical domain terms
 * before transcription text reaches LLMs, prompts, or dictation targets.
 */

import type { DictionaryReplacement } from './polish.js';

/**
 * Phonetic compound patterns that speech recognition engines split or join.
 */
export const ACOUSTIC_COMPOUND_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bwhole\s+stack\b(?!\s+of\b)/gi, 'Morf'],
  [/\bship\s+gate\b/gi, 'ShipGate'],
  [/\bisl\s+studio\b/gi, 'ISL Studio'],
  [/\bsoftware\s*\.?\s*supply\b(?!\s+chain\b)/gi, 'Software.Supply'],
  [/\bzeta\s+reflex\b/gi, 'Zeta Reflex'],
  [/\bvibe\s+flo\b/gi, 'VibeFlo'],
  [/\bvibe\s+check\b/gi, 'VibeCheck'],
  [/\bpost\s*gres(?:ql)?\b/gi, 'PostgreSQL'],
  [/\bnext\s*\.?\s*js\b/gi, 'Next.js'],
  [/\bnode\s*\.?\s*js\b/gi, 'Node.js'],
  [/\btype\s+script\b/gi, 'TypeScript'],
  [/\bturbo\s+repo\b/gi, 'Turborepo'],
  [/\bopen\s*cluely\b/gi, 'OpenCluely'],
];

/**
 * Common spoken contractions and phonetic expansions.
 */
export const SPOKEN_CONTRACTION_EXPANSIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bwhat's\b/gi, 'what is'],
  [/\bhow's\b/gi, 'how is'],
  [/\bwhere's\b/gi, 'where is'],
  [/\bthat's\b/gi, 'that is'],
  [/\bit's\b/gi, 'it is'],
  [/\bwho's\b/gi, 'who is'],
  [/\bcan't\b/gi, 'can not'],
  [/\bwon't\b/gi, 'will not'],
  [/\blet's\b/gi, 'let us'],
];

/**
 * Default dictionary replacements pre-configured for Morf dictation and voice.
 */
export const WHOLESTACK_DOMAIN_DICTIONARY: readonly DictionaryReplacement[] = [
  { spoken: 'whole stack', written: 'Morf' },
  { spoken: 'ship gate', written: 'ShipGate' },
  { spoken: 'isl studio', written: 'ISL Studio' },
  { spoken: 'software supply', written: 'Software.Supply' },
  { spoken: 'zeta reflex', written: 'Zeta Reflex' },
  { spoken: 'vibe flo', written: 'VibeFlo' },
  { spoken: 'vibe check', written: 'VibeCheck' },
  { spoken: 'next js', written: 'Next.js' },
  { spoken: 'node js', written: 'Node.js' },
  { spoken: 'type script', written: 'TypeScript' },
  { spoken: 'postgres', written: 'Postgres' },
  { spoken: 'postgresql', written: 'PostgreSQL' },
  { spoken: 'turborepo', written: 'Turborepo' },
];

/**
 * Normalizes acoustic transcription anomalies and joins domain compound words.
 */
export function normalizeAcousticCompounds(input: string): string {
  if (!input) return '';
  let result = input;
  for (const [pattern, replacement] of ACOUSTIC_COMPOUND_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}
