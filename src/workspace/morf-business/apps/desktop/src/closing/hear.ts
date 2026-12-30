/**
 * Whether the owner is closing out the day: "closing time", "closing out", "end of day", "here's my day", or a message
 * that is itself a day report ("sold about 40 tacos, ran out of carnitas by 2, Jim owes me 80"): something sold, out or
 * owed, and not a question. A question is never one ("how many tacos did we sell?", "who owes me money?"), and neither
 * is an order to Morf ("add a customer Rivera Residence", "remind me at end of day"), which stays what it is.
 */
import { asks, norm, parseReport } from './parse';

const ASKED = /\b(?:closing time|closing out|close out|closing up|end of (?:the )?day|here my day|here is my day|heres my day|close (?:out )?(?:the|my) day|wrap(?:ping)? up (?:the|my) day|cash(?:ing)? out)\b/;
/** Orders to Morf: these keep their own meaning even with a day's words in them. */
const ORDER = /^(?:show|tell|give|list|pull up|open|remind|let me|can you|could you|would you|please|help|add|create|make a|make an|make me|send|email|text|call|delete|remove|update|change|set|mark|book|invoice|schedule|import|upload|cancel|refund|order|reorder|buy|find|search|look up|check|turn|switch|start|stop)\b/;

export function closingRequest(words: string): boolean {
  const said = norm(words).replace(/^(?:(?:hey|hi|ok|okay|so|um|uh|morf|alright|well)\s+)+/, '');
  if (!said || words.trim().endsWith('?') || asks(said) || ORDER.test(said)) return false;
  if (ASKED.test(said)) return true;
  const report = parseReport(words);
  return report.sold.length + report.out.length + report.owes.length > 0;
}
