/**
 * Whether the owner is showing Morf their table or shelf: "here's my table", "opening photo", "I'm closing up, here's
 * the table", "count my table". Says which photo it is: the one that starts the day or the one that ends it. A question
 * about the table is never one ("what's on my table").
 */
const SUBJECT = /\b(?:table|shelf|shelves|display|booth|stall)\b/;
const PHOTO = /\b(?:photo|picture|pic)\b/;
const SHOWING = /\b(?:here'?s|here is|here are|this is|look at|count|check|snap|take|taking)\b/;
const CLOSE = /\b(?:clos(?:e|ing|ed)(?: up)?|end of (?:the )?(?:day|market)|packing up|packed up|wrapping up|afternoon|evening|tonight|done for the day)\b/;
const OPEN = /\b(?:open|opening|morning|start of (?:the )?day|setting up|set up)\b/;
const QUESTION = /^(?:what|who|how|when|where|why|which|did|do|does|is|are|was|were)\b/;

export function tableCountRequest(words: string): 'open' | 'close' | null {
  const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!said || said.endsWith('?') || QUESTION.test(said)) return null;
  const about = SUBJECT.test(said) || PHOTO.test(said);
  const mode = CLOSE.test(said) ? 'close' : OPEN.test(said) ? 'open' : null;
  if (mode && about) return mode;
  // No word for the time of day: a table being shown is the start of the day.
  return SUBJECT.test(said) && SHOWING.test(said) ? 'open' : null;
}
