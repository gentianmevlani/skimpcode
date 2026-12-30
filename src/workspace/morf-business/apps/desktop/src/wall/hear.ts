/**
 * Whether the owner asked Morf to read their board: "read my whiteboard", "here's the board", "read the wall calendar".
 * A question is never one ("what's on my whiteboard", "did you read the board"). "The board" and "the wall" alone are
 * loose words, so they count only next to a verb like read or scan.
 */
const STRONG = /\b(?:white ?board|chalk ?board|black ?board|wall calendar|calendar on the wall|job board|order board|schedule board)\b/;
const WEAK = /\b(?:the|my|our) (?:board|wall)\b/;
const VERB = /\b(?:read|scan|look at|take a look at|check|photo of|picture of|snapshot of|here(?:'s| is| are)|heres)\b/;
const QUESTION = /^(?:what|who|how|when|where|why|which|did|do|does|is|are|was|were|can you tell|should)\b/;
const NOT = /\b(?:board meeting|board game|board of directors|dashboard)\b/;

export function wallRequest(words: string): boolean {
  const said = words.trim().toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ');
  if (!said || QUESTION.test(said) || NOT.test(said)) return false;
  return (STRONG.test(said) || WEAK.test(said)) && VERB.test(said);
}
