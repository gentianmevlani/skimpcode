/**
 * Whether the owner asked for today's paper sheet ("print today's sheet", "print my list") or to read a marked one back
 * ("read my sheet", "scan the sheet"). A question is never either ("what's on today's sheet?"), and a spreadsheet or a
 * file is the import's, not this.
 */
const QUESTION = /^(?:what|who|how|when|where|why|which|did|do|does|is|are|was|were|should|can you tell)\b/;
const PAPER = /\b(?:sheet|list|checklist|paper|page|to-?do)s?\b/;
const FILE = /\b(?:spreadsheet|csv|excel|file|export|import)\b/;
const PRINT = /\bprint\b/;
const READ = /\b(?:read|scan|photo|picture|marked|ticked)\b/;

export function paperRequest(words: string): 'print' | 'read' | null {
  const said = words.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
  if (!said || QUESTION.test(said) || FILE.test(said) || !PAPER.test(said)) return null;
  if (PRINT.test(said)) return 'print';
  if (READ.test(said)) return 'read';
  return null;
}
