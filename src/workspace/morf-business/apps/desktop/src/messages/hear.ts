/**
 * Whether the owner asked who is waiting on them in their texts: "who's waiting on me", "check my texts", "who did I
 * forget to text back". Sending one ("text Ana I'm late") is not, and neither is "who went quiet", which the sales
 * answers own.
 */
const SEND = /^(?:text|message|send|tell|reply to|write to|email)\b/;
const TEXTS = /\b(?:texts?|messages?|imessages?|sms)\b/;
const LOOK = /\b(?:check|read|look (?:at|through|over)|go (?:through|over)|show|any|unanswered|unread|missed)\b/;
const WAITING = /\b(?:waiting (?:on|for) me|owe (?:\w+ )?(?:a |an )?(?:text|reply|answer|response)s?)\b/;
const FORGOT = /\b(?:forg[eo]t|forgotten|didn't|did not|haven't|have not|never)\b.*\b(?:(?:text(?:ed)?|writ(?:e|ten)|wrote|get|got(?:ten)?|call(?:ed)?) (?:them |him |her |you )?back|repl(?:y|ied) to|answer(?:ed)?|respond(?:ed)? to)\b/;

export function textToPaidRequest(words: string): boolean {
  const said = words.trim().toLowerCase().replace(/^(?:(?:hey |hi )?morf[,: ]+)?(?:please )?/, '').replace(/[.!?]+$/, '');
  return /^(?:(?:open|show|start) (?:me )?)?text[ -]+to[ -]+paid$/.test(said)
    || /^(?:find|show|check|look for)\b.*\b(?:unbilled|work (?:to bill|i haven['’]t billed))\b.*\b(?:texts?|messages?)\b/.test(said);
}

export function messagesRequest(words: string): boolean {
  if (textToPaidRequest(words)) return true;
  const said = words.trim().toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ');
  if (!said || SEND.test(said)) return false;
  return WAITING.test(said) || FORGOT.test(said) || (TEXTS.test(said) && LOOK.test(said));
}
