/**
 * Reading a day report: "sold about 40 tacos and a dozen horchatas, ran out of carnitas by 2, Jim owes me 80."
 *
 * Words only, no model, in the spirit of answers/understand.ts. The report is cut into clauses (at punctuation, at "and"
 * when what follows stands on its own, and before a new "ran out", "sold" or "Jim owes" in a run-on sentence), and each
 * clause is read as one of four things: something sold (a count and an item), something that ran out (an item, maybe a
 * time), someone who owes (a person and an amount), or the owner's own day total. A clause with no verb carries on from the
 * one before ("…and a dozen horchatas" is still sold). "About" is kept as a flag. A count Morf cannot be sure of ("a few",
 * "40 or 50") is kept as unknown, to be asked. Anything else goes into `missed` with its words: nothing is dropped
 * silently and nothing is guessed. Only greetings and closing words ("closing time", "slow day") are let go.
 *
 * Pure: names are matched to the owner's records afterwards (match.ts).
 */

export type Kind = 'sold' | 'out' | 'owes' | 'took';

export interface Sold { readonly said: string; readonly item: string; readonly quantity: number | null; readonly approx: boolean; readonly unit: string | null }
export interface RanOut { readonly said: string; readonly item: string; readonly when: string | null }
export interface Owes { readonly said: string; readonly person: string; readonly amount: number | null; readonly approx: boolean }
/** The owner's own figure for the day ("made about 600", "412 cash"): shown beside the itemised total, never added to it. */
export interface TookIn { readonly said: string; readonly amount: number; readonly approx: boolean; readonly label: string | null }
export interface Missed { readonly said: string }

export interface Report {
  readonly sold: readonly Sold[];
  readonly out: readonly RanOut[];
  readonly owes: readonly Owes[];
  readonly took: readonly TookIn[];
  readonly missed: readonly Missed[];
}

type Heard =
  | { readonly kind: 'sold'; readonly item: string; readonly quantity: number | null; readonly approx: boolean; readonly unit: string | null }
  | { readonly kind: 'out'; readonly item: string; readonly when: string | null }
  | { readonly kind: 'owes'; readonly person: string; readonly amount: number | null; readonly approx: boolean }
  | { readonly kind: 'took'; readonly amount: number; readonly approx: boolean; readonly label: string | null }
  | { readonly kind: 'frame' }
  | { readonly kind: 'missed' };

const FRAME: Heard = { kind: 'frame' };
const MISSED: Heard = { kind: 'missed' };

// ---------------------------------------------------------------------------------------------------------------------
// Words.

/** Lowercase words, apostrophes and punctuation gone; digits, "$", decimals, times and ranges ("40-50") kept. */
export function norm(text: string): string {
  let t = text.toLowerCase().normalize('NFKC').replace(/[‘’ʼ`´]/g, "'");
  t = t.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  t = t.replace(/\b(\w+)'s (?=(?:all )?(?:gone|out|done|empty|finished|sold out)\b)/g, '$1 is ');
  t = t.replace(/\b(we|they|you)'re\b/g, '$1 are').replace(/\bi'm\b/g, 'i am').replace(/\b(we|i|they)'ve\b/g, '$1 have').replace(/\b(\w+)n't\b/g, '$1 not');
  t = t.replace(/'s\b/g, '').replace(/'/g, '');
  t = t.replace(/&/g, ' and ').replace(/(\d)\s*\+/g, '$1 plus ').replace(/\$\s+(?=\d)/g, '$');
  t = t.replace(/(\d)-(?=\d)/g, '$1~').replace(/\.(?!\d)/g, ' ').replace(/:(?!\d)/g, ' ');
  t = t.replace(/[^a-z0-9$.:~\s]/g, ' ').replace(/~/g, '-');
  return t.replace(/\s+/g, ' ').trim();
}

const ONES: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

interface Num { readonly value: number; readonly end: number; readonly money: boolean }

function below100(w: readonly string[], j: number): Num | null {
  const t = w[j];
  if (t === undefined) return null;
  const tens = TENS[t];
  if (tens !== undefined) {
    const one = ONES[w[j + 1] ?? ''];
    return one !== undefined && one > 0 && one < 10 ? { value: tens + one, end: j + 2, money: false } : { value: tens, end: j + 1, money: false };
  }
  const one = ONES[t];
  return one === undefined ? null : { value: one, end: j + 1, money: false };
}

function below1000(w: readonly string[], j: number): Num | null {
  const lead = w[j] === 'a' && w[j + 1] === 'hundred' ? { value: 1, end: j + 1, money: false } : below100(w, j);
  if (!lead || w[lead.end] !== 'hundred') return lead;
  let value = lead.value * 100;
  let end = lead.end + 1;
  const rest = below100(w, w[end] === 'and' ? end + 1 : end);
  if (rest) { value += rest.value; end = rest.end; }
  return { value, end, money: false };
}

/** "a dozen" is 12; "and a half" after a dozen adds six. */
function dozens(w: readonly string[], n: Num): Num {
  if (w[n.end] !== 'dozen') return n;
  let value = n.value * 12;
  let end = n.end + 1;
  if (w[end] === 'and' && w[end + 1] === 'a' && w[end + 2] === 'half') { value += 6; end += 3; }
  return { value, end, money: n.money };
}

/** A number said in words: "forty two", "a hundred and twenty", "three hundred fifty", "two thousand", "half a dozen". */
export function wordNumber(w: readonly string[], j: number): Num | null {
  if ((w[j] === 'half' && w[j + 1] === 'a' && w[j + 2] === 'dozen') || (w[j] === 'a' && w[j + 1] === 'half' && w[j + 2] === 'dozen')) return { value: 6, end: j + 3, money: false };
  if (w[j] === 'half' && w[j + 1] === 'dozen') return { value: 6, end: j + 2, money: false };
  if (w[j] === 'dozen') return dozens(w, { value: 1, end: j, money: false });
  if (w[j] === 'a' && w[j + 1] === 'dozen') return dozens(w, { value: 1, end: j + 1, money: false });
  const head = w[j] === 'a' && (w[j + 1] === 'thousand' || w[j + 1] === 'grand') ? { value: 1, end: j + 1, money: false } : below1000(w, j);
  if (!head) return null;
  if (w[head.end] === 'thousand' || w[head.end] === 'grand') {
    let value = head.value * 1000;
    let end = head.end + 1;
    const rest = below1000(w, w[end] === 'and' ? end + 1 : end);
    if (rest) { value += rest.value; end = rest.end; }
    return { value, end, money: w[head.end] === 'grand' };
  }
  return dozens(w, head);
}

/** Phrases tried at a position, longest first: how many words matched. */
function phraseAt(w: readonly string[], j: number, phrases: readonly (readonly string[])[]): number {
  for (const p of phrases) if (p.every((word, k) => w[j + k] === word)) return p.length;
  return 0;
}
const list = (...phrases: string[]) => phrases.map((p) => p.split(' ')).sort((a, b) => b.length - a.length);

/** Said before a number: the owner is giving it roughly. */
const HEDGES = list('about', 'around', 'roughly', 'approximately', 'approx', 'like', 'maybe', 'probably', 'nearly', 'almost', 'over', 'under',
  'close to', 'more than', 'less than', 'at least', 'just over', 'just under', 'a little over', 'a bit over', 'a little under', 'something like',
  'somewhere around', 'upwards of', 'north of', 'round about', 'roughly about', 'about like', 'like about', 'around about', 'probably about', 'maybe about', 'easily', 'easy');
/** Not a number at all: Morf asks. */
const VAGUE = list('a couple of', 'a couple', 'couple of', 'couple', 'a few', 'few', 'several', 'a bunch of', 'bunch of', 'a whole bunch of', 'a lot of', 'a lot',
  'lots of', 'lots', 'tons of', 'a ton of', 'a handful of', 'handful of', 'some', 'plenty of', 'loads of', 'a load of', 'heaps of', 'many', 'a good amount of',
  'a good number of', 'a good few', 'a fair amount of', 'a fair few', 'quite a few', 'a number of', 'a whole lot of');
/** After "a", these make it part of a number or a vague amount, not "one". */
const AFTER_A = new Set(['hundred', 'thousand', 'grand', 'dozen', 'half', 'couple', 'few', 'bunch', 'lot', 'ton', 'handful', 'whole', 'load', 'good', 'fair', 'number', 'little', 'bit']);

export interface Qty {
  /** null: said but not as a number ("a few", "40 or 50"). */
  readonly value: number | null;
  readonly approx: boolean;
  /** "a" or "an": one, but only as part of a list of things sold. */
  readonly article: boolean;
  /** Said as money: "$80", "80 bucks", "2 grand". */
  readonly money: boolean;
  readonly end: number;
}

const SIZES = new Set(['oz', 'ounce', 'ounces', 'inch', 'inches', 'ft', 'mm', 'cm', 'ml', 'x', 'watt', 'volt', 'mile', 'piece']);
const isDigits = (t: string | undefined) => t !== undefined && /^\$?\d+(?:\.\d+)?(?:k|ish)?$/.test(t);
const startsNumber = (w: readonly string[], j: number) => isDigits(w[j]) || wordNumber(w, j) !== null;

/** A count or an amount at position i, with what was said around it. */
export function readQty(w: readonly string[], i: number): Qty | null {
  let j = i;
  let approx = false;
  for (let h = phraseAt(w, j, HEDGES); h; h = phraseAt(w, j, HEDGES)) { approx = true; j += h; }
  const vague = phraseAt(w, j, VAGUE);
  if (vague) return { value: null, approx, article: false, money: false, end: j + vague };
  const t = w[j];
  if (t === undefined) return null;
  if (/^\$?\d+(?:\.\d+)?-\$?\d+(?:\.\d+)?$/.test(t)) return { value: null, approx, article: false, money: t.startsWith('$'), end: j + 1 };
  let n: Num | null = null;
  const digits = /^(\$)?(\d+(?:\.\d+)?)(k|ish)?$/.exec(t);
  if (digits) {
    let value = Number(digits[2]);
    let money = Boolean(digits[1]);
    if (digits[3] === 'k') { value *= 1000; money = true; }
    if (digits[3] === 'ish') approx = true;
    let end = j + 1;
    if (w[end] === 'thousand' || w[end] === 'grand' || w[end] === 'k') { value *= 1000; money ||= w[end] !== 'thousand'; end++; }
    else if (w[end] === 'hundred') { value *= 100; end++; }
    n = dozens(w, { value, end, money });
  } else {
    n = wordNumber(w, j);
  }
  if (!n) {
    if ((t === 'a' || t === 'an') && !AFTER_A.has(w[j + 1] ?? '') && w[j + 1] !== undefined) return { value: 1, approx, article: true, money: false, end: j + 1 };
    return null;
  }
  let { value, end, money } = n as { value: number | null; end: number; money: boolean };
  // "8 oz jars", "24 in shovel": a size, part of the item's name.
  if (SIZES.has(w[end] ?? '')) return null;
  // "40 or 50", "40 to 50": a range is not a number.
  if ((w[end] === 'or' || w[end] === 'to') && w[end + 1] !== 'so' && startsNumber(w, end + 1)) {
    const second = readQty(w, end + 1);
    return { value: null, approx, article: false, money: money || Boolean(second?.money), end: second?.end ?? end + 2 };
  }
  if (w[end] === 'ish') { approx = true; end++; }
  else if (w[end] === 'or' && w[end + 1] === 'so') { approx = true; end += 2; }
  else if (w[end] === 'give' && w[end + 1] === 'or' && w[end + 2] === 'take') { approx = true; end += 3; }
  else if (w[end] === 'odd' || w[end] === 'something' || (w[end] === 'plus' && !startsNumber(w, end + 1))) { approx = true; end++; }
  if (w[end] === 'bucks' || w[end] === 'buck' || w[end] === 'dollars' || w[end] === 'dollar') { money = true; end++; }
  return { value, approx, article: false, money, end };
}

/** A word made singular, plainly: tacos → taco, batteries → battery, boxes → box, flushes → flush. */
export function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ches|shes|sses|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

// ---------------------------------------------------------------------------------------------------------------------
// Clause readers.

const FILLER = /^(?:(?:and|also|plus|oh|um|uh|uhh|umm|er|so|then|but|ok|okay|alright|all right|well|anyway|anyways|yeah|yes|yep|hey|morf|only|just|today|tonight|this morning|this afternoon|this evening|lastly|finally|n|we also|i also|and then|oh yeah|and also|other than that|on top of that|after that|in total|altogether)\s+)+/;
const FRAME_LEAD = /^(?:(?:its |it is )?closing time|closing out|close out|closing up|end of (?:the )?day|here is my day|here my day|heres my day|here is the day|heres the day|my day|(?:(?:on|at|for) )?(?:the )?(?:(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|farmers|weekend|craft|holiday|night|morning|todays|today) )?(?:market|shift|lunch rush|lunch|dinner|event|fair|show|pop up|popup)|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+/;
const CLAUSE_HEDGE = /\b(?:i think|i guess|i believe|i reckon|i am pretty sure|im pretty sure|pretty sure|probably|maybe|roughly)\b/;

const FRAMES = new RegExp(`^(?:(?:its|it is|ok|okay|alright|so|well|hey|morf)\\s+)*(?:${[
  'closing time', 'closing out', 'close out', 'closing up', 'closed up', 'time to close', 'end of (?:the )?day(?: report)?', 'here my day', 'here is my day', 'heres my day',
  'here is the day', 'heres the day', 'my day', 'day report', 'daily report', 'todays numbers', 'today numbers', 'the numbers', 'wrapping up(?: the day)?', 'wrap up',
  'we are closed', 'were closed', 'all done', 'done for the day', 'done', 'that is it', 'thats it', 'that is all', 'thats all', 'that is everything', 'thats everything',
  'good night', 'goodnight', 'night', 'thanks', 'thank you', 'ok', 'okay', 'alright', 'so', 'um', 'uh', 'morf', 'today', 'tonight', 'and', 'oh', 'day',
].join('|')})(?:\\s+(?:morf|for today|for the day|today|tonight|then|please))*$`);
const MOOD = /^(?:(?:it was|it is|was|what|had|a|an|pretty|real|really|super|kind of|kinda|such|very|another|the|one|overall|today was|today)\s+)*(?:slow|busy|good|great|bad|rough|long|decent|quiet|dead|crazy|solid|nice|steady|big|light|weird|hot|cold|rainy|ok|okay|fine|normal|average|so so|slammed|packed|killer|wild|strong|weak|meh)(?:\s+(?:day|night|shift|one|lunch|lunch rush|rush|morning|afternoon|evening|service|market|week|today|tonight|overall|all in all|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend))*$/;

const AUX = new Set(['did', 'do', 'does', 'is', 'are', 'was', 'were', 'can', 'could', 'should', 'will', 'would', 'have', 'has', 'am', 'shall']);
const WH = /^(?:what|whats|who|whos|whose|how|hows|when|whens|where|wheres|which|why|whys)\b/;

/** Asking, not telling: "did we sell any churros", "how much does Jim owe me". "Did 40 tacos" is telling. */
export function asks(n: string): boolean {
  if (WH.test(n)) return true;
  const w = n.split(' ');
  if (!AUX.has(w[0] ?? '') || w.length < 2) return false;
  return w[1] !== 'out' && w[1] !== 'not' && readQty(w, 1) === null;
}

/** An order to Morf, or something to do, not something that happened. */
const COMMAND = /^(?:show|tell|give|list|pull up|open|remind|let me|can you|could you|would you|please|help|add|create|make a|make an|make me|send|email|text|call|delete|remove|update|change|set|mark|book|invoice|schedule|import|upload|cancel|refund|order|reorder|buy|need|needs|we need|i need|gotta|got to|have to|has to|need to|should|remember|note|log|record|save|undo|start|stop|turn|switch|find|search|look up|check|running low|getting low|low on|we are low|were low|almost out)\b/;

const PRONOUNS = new Set(['who', 'he', 'she', 'they', 'him', 'her', 'them', 'it', 'that', 'this', 'these', 'those', 'someone', 'somebody', 'anyone', 'anybody',
  'everyone', 'everybody', 'nobody', 'i', 'we', 'you', 'us', 'me', 'which', 'what', 'everything', 'nothing', 'something', 'anything', 'there', 'his', 'their', 'my', 'our']);
/** Verbs: a name or an item with one of these in it has run into the next clause. */
const VERBISH = new Set(['ran', 'run', 'sold', 'owes', 'owe', 'owed', 'made', 'took', 'paid', 'pay', 'is', 'was', 'were', 'are', 'had', 'has', 'have', 'died',
  'broke', 'said', 'went', 'came', 'did', 'put', 'got', 'gone', 'be', 'been', 'will', 'out', 'didnt', 'not']);
/** Counted, but not something sold: "40 customers", "12 orders", "6 cars". */
const NOT_ITEM = new Set(['customer', 'people', 'person', 'folk', 'folks', 'guest', 'car', 'vehicle', 'ticket', 'order', 'sale', 'sales', 'transaction', 'hour', 'minute',
  'buck', 'dollar', 'thing', 'stuff', 'time', 'day', 'week', 'kid', 'one', 'job', 'everything', 'anything', 'something', 'nothing', 'more', 'lot', 'today', 'it',
  'tomorrow', 'yesterday', 'tonight', 'later', 'morning', 'afternoon', 'evening', 'town', 'office', 'luck', 'patience', 'steam', 'breath', 'here']);
/** The same, last in a longer phrase ("40 happy customers"); "brake jobs" and "catering orders" are still things sold. */
const NOT_ITEM_TAIL = new Set(['customer', 'people', 'person', 'folk', 'guest', 'car', 'vehicle', 'ticket', 'transaction', 'buck', 'dollar', 'minute', 'day', 'week', 'time', 'kid']);
/** Small words that never start or end the name of a thing. */
const FUNCTION = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'by', 'at', 'in', 'on', 'for', 'from', 'with', 'plus', 'but', 'than', 'as', 'so', 'then', 'n']);
/** Containers: the product's own price is for one of it, not a case of it (unless its name says so). */
export const CONTAINERS = new Set(['case', 'box', 'crate', 'tray', 'flat', 'pack', 'pound', 'lb', 'gallon', 'gal', 'quart', 'qt', 'carton', 'sack', 'bucket', 'pallet']);
/** Counted things: "3 bags of ice melt" is three of the item. */
const COUNTED = new Set(['bag', 'bottle', 'jar', 'can', 'roll', 'tin', 'pair', 'set', 'loaf', 'loave', 'order', 'plate', 'serving', 'bowl', 'cup', 'glass', 'slice', 'piece', 'hour', 'round', 'scoop', 'basket']);

/** Detail about the list, not a new line in it: "mostly cedar", "all the rest". */
const DETAIL = /^(?:mostly|mainly|mainly the|all|including|except|especially|plus|same|rest|the rest|most|lots|lot|a lot|pretty much|basically|no|not|nothing|none|everything)\b/;
const words = (s: string) => (s ? s.split(' ') : []);

function cleanItem(raw: string): string {
  let t = raw;
  for (let before = ''; before !== t;) {
    before = t;
    t = t.replace(/^(?:of|the|our|my|those|these|them|that|this|some|more|extra|all|each|worth of|total|other|different|kinds of|types of|kind of|type of|of our|of my|of the)\s+/, '');
    t = t.replace(/\s+(?:today|tonight|this morning|this afternoon|this evening|so far|in total|total|all day|altogether|easy|easily|or so|each|apiece|too|as well|also|again|sold|went|went out|out the door|moved|were sold|got sold|left|already|now|still|though)$/, '');
  }
  return t.replace(/\s+(?:at|in|on|for|to|from|during|with|off|by|before|after|until|till|around)\s.*$/, '').trim();
}

function validItem(item: string, maxWords: number): boolean {
  const w = words(item);
  if (!w.length || w.length > maxWords) return false;
  if (PRONOUNS.has(w[0]!) || w.some((x) => VERBISH.has(x))) return false;
  if (w.length === 1 && (NOT_ITEM.has(w[0]!) || NOT_ITEM.has(stem(w[0]!)))) return false;
  if (w.length > 1 && NOT_ITEM_TAIL.has(stem(w[w.length - 1]!))) return false;
  if (FUNCTION.has(w[0]!) || FUNCTION.has(w[w.length - 1]!)) return false;
  // "40 tacos" is a count and an item, not an item; "60k service" and "8 oz jars" are items.
  const q = readQty(w, 0);
  return q === null || q.value === null || q.money;
}

/** A time said after something ran out: "by 2", "around lunch", "early". */
const TIME_TAIL = /^(.+?)\s+((?:by|at|around|about|before|after|right after|right before|just after|just before|right at|since|until|till|close to|toward|towards|sometime around|somewhere around|early|late|mid|halfway|half way|in the|first thing|pretty early|super early|real early|this morning|this afternoon|this evening|tonight|during|like by|like around)\b.*)$/;
const TIME_START = /^(?:by|at|around|about|before|after|right|just|since|until|till|close|toward|towards|sometime|somewhere|early|late|mid|halfway|half|in the|first|pretty|super|real|this|tonight|during|like)\b/;

function outOf(rest: string, whenTail: string | null = null): Heard | null {
  let item = rest;
  let when = whenTail;
  for (let before = ''; before !== item;) { before = item; item = item.replace(/\s+(?:already|again|too|as well|also|completely|totally|today|now|entirely|tomorrow|later|next week|this week)$/, ''); }
  const t = TIME_TAIL.exec(item);
  if (t) { item = t[1]!; when = t[2]!; }
  item = cleanItem(item);
  if (!validItem(item, 5)) return null;
  if (when && /^(?:today|now)$/.test(when)) when = null;
  return { kind: 'out', item, when: when ? when.trim() : null };
}

const OUT_LEAD: readonly RegExp[] = [
  /^(?:(?:we|i|they) )?(?:(?:have|had|just|finally|completely|totally|already|also) )*(?:ran|run)(?: (?:all|completely|totally|clean|right|clear|plumb))? out (?:of|on) (.+)$/,
  /^(?:(?:we|i|they) )?(?:(?:are|am|were|was|is|got|been|have been|ended up|are now|were now|also|all|totally|completely|clean|fresh|plumb|flat|pretty much|basically|officially|now|already) )*out (?:of|on) (.+)$/,
  /^(?:(?:we|i|they) )?(?:(?:also|just|totally|completely|already) )*(?:sold|sell) (?:(?:all|completely|totally|clean|right) )?out (?:of|on) (.+)$/,
  /^(?:(?:we|i|they) )?(?:(?:have|had|got) )?(?:no more|none left of|nothing left of) (.+)$/,
  /^(?:(?:we|i) )?(?:86d|86ed|eighty sixed|eighty six d) (.+)$/,
];
const NONE_LEFT = /^(?:there (?:is|was|are|were) )?no (.+?) left(?: (.+))?$/;
const OUT_TAIL = /^(.+?) (?:(?:is|was|are|were|got) )?(?:all |completely |totally |pretty much |basically )?(?:ran out|run out|sold out|out|gone|done|finished|empty|86d|86ed|eighty sixed|ran dry)(?: (.+))?$/;

function readOutLead(n: string): Heard | null {
  for (const re of OUT_LEAD) {
    const m = re.exec(n);
    if (m) return outOf(m[1]!);
  }
  const none = NONE_LEFT.exec(n);
  if (none && (!none[2] || TIME_START.test(none[2]))) return outOf(none[1]!, none[2] ?? null);
  return null;
}

function readOutTail(n: string): Heard | null {
  const m = OUT_TAIL.exec(n);
  const tail = m?.[2]?.replace(/^(?:(?:again|already|too|today|completely|totally|early|now)(?: |$))+/, '').trim() || null;
  if (!m || (tail && !TIME_START.test(tail))) return null;
  return outOf(m[1]!, tail ?? (/\b(?:early|late)\b/.exec(m[2] ?? '')?.[0] ?? null));
}

/** An amount owed: "80", "$80", "eighty bucks", "a hundred and twenty". Anything else after it means Morf is not sure. */
const MONEY_REST = /^(?:(?:bucks|dollars|dollar|today|still|total|now|back|again|tomorrow|later|altogether|in total|so far|right now|at the moment|or so|easy|cash|in cash|on it|even)(?: |$))*(?:(?:for|from|on|since|by|until|till|at|after|before|this|next|over|in|with|plus) .*)?$/;

function readMoney(rest: string): { amount: number | null; approx: boolean } {
  const w = words(rest.replace(/^(?:(?:the|his|her|their|that|those|all|another|full|whole)\s+)+/, ''));
  const q = readQty(w, 0);
  if (!q || q.value === null || q.article) return { amount: null, approx: q?.approx ?? false };
  if (!MONEY_REST.test(w.slice(q.end).join(' '))) return { amount: null, approx: q.approx };
  return { amount: q.value, approx: q.approx };
}

function cleanPerson(raw: string): string | null {
  let p = raw;
  for (let before = ''; before !== p;) { before = p; p = p.replace(/^(?:and|also|oh|then|so|plus|but|the|n|um|uh)\s+/, '').replace(/\s+(?:still|also|now|only|prob|probably|too)$/, ''); }
  // "Jim from the body shop": the name is Jim; the rest stays in the words shown with the line.
  p = p.replace(/\s+(?:from|over at|down at|at)\s.+$/, '');
  const w = words(p);
  if (!w.length || w.length > 4) return null;
  if (w.some((x) => PRONOUNS.has(x) || VERBISH.has(x) || /\d/.test(x)) || ['a', 'an', 'some', 'one', 'this', 'that', 'no'].includes(w[0]!)) return null;
  if (w.some((x) => /^(?:customer|guy|lady|tab|account|cash|card|cards|total|sales|drawer|register|till|tips)$/.test(x))) return null;
  return p;
}

/** [form, which group is the person]: 1 = "<person> … <amount>", 2 = "<amount> … <person>". */
const OWES_FORMS: readonly (readonly [RegExp, 1 | 2])[] = [
  [/^(.+?) (?:(?:still|also|now|only|prob|probably) )*(?:owes|owe|owed)(?: (?:me|us|the shop|the truck|the store|the studio|the garage))?(?: (.*))?$/, 1],
  [/^(?:put|stuck|stick|threw|throw|added|add|charged|charge|ran|run) (.+?) (?:on|to|onto) (.+?) (?:tab|account|bill|credit)$/, 2],
  [/^put (.+?) down for (.+)$/, 1],
  [/^(.+?) (?:put|ran up|run up|charged|added|has|had|got|left|took) (?:(?:a|another) )?(.+?) (?:on (?:his|her|their|the|a|my) (?:tab|account)|on tab|on (?:a )?credit|on account)$/, 1],
  [/^(.+?) (?:has|had|got|has got|opened|started|ran up|run up) (?:(?:a|his|her|their|another) )?(?:tab|account) (?:of|for|at|worth) (.+)$/, 1],
  [/^(.+?) (?:tab|account|bill) (?:(?:is|was|came to|comes to|is at|is up to|is now|now|at|up to|of|for|stands at|sits at) )?(.+)$/, 1],
  [/^(.+?) (?:still )?(?:did not|has not|have not|never|didnt|hasnt|havent) (?:pay|paid)(?: (?:me|us))?(?: (?:for|back))?(?: (.+))?$/, 1],
  [/^(.+?) (?:will|is going to|is gonna|gonna|promised to|is to) pay(?: (?:me|us))?(?: back)?(?: (.+))?$/, 1],
  [/^(.+?) is good for (.+)$/, 1],
  [/^(.+?) on (.+?) tab$/, 2],
];

function readOwes(n: string, approx: boolean): Heard | null {
  for (const [re, personAt] of OWES_FORMS) {
    const m = re.exec(n);
    if (!m) continue;
    const person = cleanPerson(m[personAt]!);
    if (!person) continue;
    const money = readMoney(m[personAt === 1 ? 2 : 1] ?? '');
    // "45 on Maria's tab": the amount first must be one.
    if (personAt === 2 && money.amount === null) continue;
    return { kind: 'owes', person, amount: money.amount, approx: approx || money.approx };
  }
  return null;
}

/** Words that may follow the owner's own total: when, where, and how it was paid. */
const TOOK_TAIL = new Set(['today', 'tonight', 'total', 'all', 'day', 'for', 'the', 'so', 'far', 'altogether', 'gross', 'net', 'in', 'sales', 'of', 'worth', 'on', 'it',
  'that', 'was', 'is', 'cash', 'card', 'cards', 'credit', 'check', 'checks', 'venmo', 'zelle', 'square', 'at', 'market', 'truck', 'counter', 'shop', 'stand', 'booth',
  'fair', 'show', 'this', 'morning', 'afternoon', 'evening', 'easy', 'before', 'after', 'tips', 'and', 'by', 'from', 'through', 'store', 'studio', 'garage', 'register',
  'till', 'drawer', 'deposit', 'which', 'with', 'lunch', 'dinner', 'shift', 'event', 'just', 'about', 'roughly', 'or', 'not', 'counting', 'including']);
const PAID_BY: readonly (readonly [RegExp, string])[] = [[/\bcash\b/, 'cash'], [/\b(?:cards?|credit|square)\b/, 'on cards'], [/\bchecks?\b/, 'in checks'], [/\bvenmo\b/, 'on Venmo'], [/\bzelle\b/, 'on Zelle']];
const labelOf = (tail: string): string | null => PAID_BY.find(([re]) => re.test(tail))?.[1] ?? null;
const DAY_WORDS = new Set(['today', 'tonight', 'total', 'in', 'all', 'day', 'for', 'the', 'so', 'far', 'altogether', 'this', 'morning', 'afternoon', 'evening', 'easy']);
const MONEY_WORDS = /\b(?:cash|cards?|credit|checks?|venmo|zelle|square|sales|total|gross|net|worth)\b/;

const TOOK_VERB = /^(?:(?:we|i) )?(?:also )?(made|make|took in|take in|taken in|brought in|bring in|pulled in|pull in|cleared|grossed|netted|did|done|rang up|rung up|banked|collected|cashed out(?: at| with)?|closed out(?: at| with)?|closed (?:at|with)|ended(?: up)? (?:at|with)|finished (?:at|with)|came (?:in )?(?:at|to)|totaled|totalled|hit|got|sold|had) (.+)$/;
/** These need "$", "bucks" or "cash" to be money: "did 40" could be 40 tacos. */
const COUNT_VERBS = new Set(['did', 'done', 'got', 'sold', 'had']);
const TOOK_SUBJECT = /^(?:(?:the|my|our|total|todays|today) )*(card sales|cash sales|credit cards?|cash ?out|cashout|cash|cards|card|credit|square|venmo|zelle|checks?|drawer|till|register|total|totals|sales|takings|take|deposit|gross)(?: (?:total|totals|sales|takings))?(?: (was|is|were|are|came to|comes to|came in at|at|had|of|hit|totaled|totalled|was at|ended at|ended up at|came out to|is at))? (.+)$/;

function tookFrom(rest: string, approx: boolean, needCue: boolean, label: string | null): Heard | null {
  const w = words(rest);
  const q = readQty(w, 0);
  if (!q || q.value === null || q.article) return null;
  const at = w.findIndex((x, i) => i >= q.end && (x === 'at' || x === 'from'));
  const tail = w.slice(q.end, at >= 0 ? at : undefined);
  if (!tail.every((x) => TOOK_TAIL.has(x))) return null;
  const said = tail.join(' ');
  // "did 40 today" could be 40 tacos; "did about 2,400 today" is money. Hundreds with nothing after but the day are money.
  if (needCue && !q.money && !MONEY_WORDS.test(said) && !(q.value >= 100 && tail.every((x) => DAY_WORDS.has(x)))) return null;
  return { kind: 'took', amount: q.value, approx: approx || q.approx, label: label ?? labelOf(said) };
}

function readTook(n: string, w: readonly string[], approx: boolean): Heard | null {
  const verb = TOOK_VERB.exec(n);
  if (verb) { const t = tookFrom(verb[2]!, approx, COUNT_VERBS.has(verb[1]!), null); if (t) return t; }
  const subject = TOOK_SUBJECT.exec(n);
  if (subject) {
    const what = subject[1]!;
    const label = /^cash(?: sales)?$/.test(what) ? 'cash' : /card|credit|square/.test(what) ? 'on cards' : /check/.test(what) ? 'in checks' : what === 'venmo' ? 'on Venmo'
      : what === 'zelle' ? 'on Zelle' : /drawer|till|register/.test(what) ? 'in the drawer' : null;
    // "cards 12" could be twelve greeting cards: card words need a verb or a dollar sign.
    const t = tookFrom(subject[3]!, approx, /card|credit|check|square/.test(what) && !subject[2], label);
    if (t) return t;
  }
  // "412 cash", "300 on cards", "412 of it was cash".
  const q = readQty(w, 0);
  if (q && q.value !== null && !q.article) {
    const tail = w.slice(q.end).join(' ');
    const paid = labelOf(tail);
    if (paid && (q.money || /^(?:(?:of (?:it|that)|was|is|were) )*(?:in|on|by|from|was|is)\b/.test(tail) || paid === 'cash')) return tookFrom(n, approx, false, null);
  }
  return null;
}

const SOLD_VERB = /^(?:(?:we|i|they) )?(?:(?:also|just|only|probably|easily) )*(sold|sell|moved|served|did|done|went through|got through|go through|rang up|rung up|had|pushed|cut|replaced|put in|installed|swapped|unloaded|got rid of|ran through|knocked out|cranked out|sold off|billed|charged for|charged|got) (.+)$/;
/** Verbs where "a" is not "one": "had a good day", "got a flat". */
const NO_ARTICLE = new Set(['had', 'got', 'moved', 'pushed', 'unloaded', 'got rid of', 'ran through', 'knocked out', 'cranked out', 'went through', 'got through', 'go through']);

function soldFrom(w: readonly string[], approx: boolean, article: boolean): Heard | null {
  const q = readQty(w, 0);
  if (!q || q.money || (q.article && !article)) return null;
  let k = q.end;
  let unit: string | null = null;
  const u = w[k] === undefined ? '' : stem(w[k]!);
  if ((CONTAINERS.has(u) || COUNTED.has(u)) && w[k + 1] !== undefined && !(w[k + 1] === 'of' && w[k + 2] === undefined)) {
    if (CONTAINERS.has(u)) unit = u;
    k++;
    if (w[k] === 'of') k++;
  }
  const item = cleanItem(w.slice(k).join(' '));
  if (!validItem(item, 6)) return null;
  return { kind: 'sold', item, quantity: q.value, approx: approx || q.approx, unit };
}

function readSold(n: string, approx: boolean): Heard | null {
  const m = SOLD_VERB.exec(n);
  if (!m) return null;
  return soldFrom(words(m[2]!), approx, !NO_ARTICLE.has(m[1]!));
}

/** A clause with no verb, read by what came before it. */
function readMore(n: string, w: readonly string[], ctx: Kind | null, approx: boolean, alone: boolean): Heard | null {
  const q = readQty(w, 0);
  if (q && !q.money) {
    const real = q.value !== null && !q.article;
    // "12 horchatas" stands alone; "a dozen horchatas", "a few churros" only carry on a list of things sold.
    if (real || ctx === 'sold') { const s = soldFrom(w, approx, ctx === 'sold'); if (s) return s; }
  }
  if (ctx === 'owes') {
    // "…and Maria 45"
    for (let k = 1; k < w.length; k++) {
      const person = cleanPerson(w.slice(0, k).join(' '));
      const money = readMoney(w.slice(k).join(' '));
      if (person && money.amount !== null) return { kind: 'owes', person, amount: money.amount, approx: approx || money.approx };
    }
  }
  if (ctx === 'sold' || ctx === null) {
    // "horchatas 12", "brisket tacos about 30"
    for (let k = 1; k < w.length; k++) {
      const tail = readQty(w, k);
      if (!tail || tail.end !== w.length || tail.value === null || tail.article || tail.money) continue;
      const item = cleanItem(w.slice(0, k).join(' '));
      if (validItem(item, 5)) return { kind: 'sold', item, quantity: tail.value, approx: approx || tail.approx, unit: null };
    }
  }
  if (ctx === 'out' && w.length <= 4) return outOf(n);
  // "…, diagnostic on the Civic": named in a list of things sold, with no count, as a clause of its own (never the
  // "salsa" of "chips and salsa"): Morf asks how many.
  if (alone && ctx === 'sold' && w.length <= 5 && !DETAIL.test(n)) {
    const item = cleanItem(n);
    if (validItem(item, 3)) return { kind: 'sold', item, quantity: null, approx, unit: null };
  }
  return null;
}

/** `alone`: the clause is final, not a part being tried while cutting a sentence. */
function read(raw: string, ctx: Kind | null, alone = false): Heard {
  let n = norm(raw).replace(FILLER, '');
  if (!n) return FRAME;
  if (raw.trim().endsWith('?') || asks(n)) return MISSED;
  n = n.replace(FRAME_LEAD, '').replace(FILLER, '');
  const hedged = n.replace(CLAUSE_HEDGE, ' ').replace(/\s+/g, ' ').trim();
  const approx = hedged !== n;
  n = hedged.replace(FILLER, '');
  // "I think" with nothing after it says nothing.
  if (!n) return approx ? MISSED : FRAME;
  if (FRAMES.test(n) || MOOD.test(n) || FRAME_LEAD.test(`${n} `)) return FRAME;
  if (asks(n) || COMMAND.test(n)) return MISSED;
  const w = words(n);
  return readOutLead(n) ?? readOwes(n, approx) ?? readTook(n, w, approx) ?? readSold(n, approx) ?? readOutTail(n) ?? readMore(n, w, ctx, approx, alone) ?? MISSED;
}

// ---------------------------------------------------------------------------------------------------------------------
// Cutting a report into clauses.

/** At punctuation. Decimals ("12.50") and thousands ("1,200") are not cuts, and "Mrs. Lee" is one name. */
function pieces(text: string): string[] {
  return text
    .replace(/\b(mr|mrs|ms|dr|st|jr|sr|mt|ft|oz|lb|lbs|no|approx)\./gi, '$1․')
    .split(/(?<=\?)|[\n;!]+|\.(?!\d)|,(?!\d{3}(?!\d))|\s[-–—]+\s/)
    .map((s) => s.replace(/․/g, '.').trim())
    .filter(Boolean);
}

const CONJ = new Set(['and', 'plus', 'then', 'also', '&', 'but', 'n']);
/** A word before which a run-on sentence may start a new clause: "…by 2 Jim owes me 80". */
const STARTS = /^(?:(?:we|i|they) )?(?:just )?(?:ran out|run out|sold|took in|brought in|made|are out|am out|out of)\b/;
const NO_BREAK = new Set(['we', 'i', 'they', 'just', 'all', 'also', 'totally', 'completely', 'have', 'had', 'are', 'were', 'am', 'is', 'and', 'then', 'plus', 'but', 'probably',
  'only', 'easily', 'a', 'an', 'the', 'of', 'half', 'about', 'around', 'like', 'maybe', 'roughly', 'nearly', 'almost', 'over', 'under', 'by', 'at', 'to', 'or', 'than',
  'least', 'close', 'some', 'me', 'us', 'owes', 'owe', 'owed', 'for', 'on', 'in', 'up', 'approximately', 'approx', 'ran', 'run', 'sold']);

const isReport = (h: Heard) => h.kind !== 'missed' && h.kind !== 'frame';
const kindOf = (h: Heard, ctx: Kind | null): Kind | null => (isReport(h) ? (h.kind as Kind) : h.kind === 'missed' ? null : ctx);

/**
 * Cuts a piece at "and" when what follows reads on its own (or carries on the list), and before a new clause in a
 * run-on sentence. "Chips and salsa" stays one item; "40 tacos and 12 horchatas" is two.
 */
function splitPiece(piece: string, ctx: Kind | null): string[] {
  const w = piece.split(/\s+/);
  const n = w.map((x) => norm(x));
  const cuts: { at: number; conj: boolean }[] = [];
  for (let k = 1; k < w.length; k++) {
    // "a hundred and forty", "a dozen and a half" are one number.
    // "&" joins names ("Fern & Fable", "Chips & Salsa"), never clauses.
    if (w[k] === '&') continue;
    if (CONJ.has(n[k]!)) { if (!/^(?:hundred|thousand|grand|dozen)$/.test(n[k - 1]!)) cuts.push({ at: k, conj: true }); continue; }
    const rest = norm(w.slice(k).join(' '));
    const prev = n[k - 1]!;
    if (NO_BREAK.has(prev) || CONJ.has(prev)) continue;
    const q = /^[\d$]/.test(w[k]!) && !/^\$?[\d,.]+(?:k|ish)?$/.test(w[k]!) ? null : readQty(words(rest), 0);
    const owesSoon = n.slice(k, k + 4).some((x) => x === 'owes' || x === 'owe' || x === 'owed');
    if ((q && q.value !== null && !q.article && !q.money) || STARTS.test(rest) || owesSoon) cuts.push({ at: k, conj: false });
  }
  const out: string[] = [];
  let from = 0;
  let here = ctx;
  for (let c = 0; c < cuts.length; c++) {
    const cut = cuts[c]!;
    if (cut.at <= from) continue;
    const left = w.slice(from, cut.at).join(' ');
    const start = cut.conj ? cut.at + 1 : cut.at;
    // What follows, up to the next place it could be cut, or to the end.
    const rights = [w.slice(start, cuts[c + 1]?.at ?? w.length).join(' '), w.slice(start).join(' ')].filter(Boolean);
    if (!rights.length) continue;
    const l = read(left, here);
    const lk = kindOf(l, here);
    // A left part Morf did not catch is cut off only at "and", and only before a clause that stands on its own.
    let ok: boolean;
    if (cut.conj) {
      // "Fern and Fable owe 312" is one customer: a part that only carries on the list is not cut from someone who owes.
      const carriesOn = l.kind !== 'missed' && !isReport(read(left, null));
      ok = l.kind === 'missed' ? rights.some((r) => isReport(read(r, null))) : rights.some((r) => { const h = read(r, lk); return isReport(h) && !(carriesOn && h.kind === 'owes'); });
    }
    else {
      // In a run-on sentence the part before the cut is a whole clause by itself ("Harlow" of "Harlow Tech still owes" is
      // not), and an amount still to come belongs to it ("Gary will pay 612 tomorrow").
      const alone = read(left, null);
      ok = (alone.kind === 'frame' || (isReport(alone) && !(alone.kind === 'owes' && alone.amount === null))) && rights.some((r) => isReport(read(r, lk)));
    }
    if (!ok) continue;
    out.push(left);
    from = cut.conj ? cut.at + 1 : cut.at;
    here = lk;
  }
  out.push(w.slice(from).join(' '));
  return out.filter((s) => s.trim());
}

/** The words of a clause as the owner said them, without the "and" or "closing time:" in front. */
function tidy(part: string): string {
  let s = part.trim();
  for (let before = ''; before !== s;) {
    before = s;
    s = s.replace(/^(?:and|also|plus|then|but|so|oh|ok(?:ay)?|alright|um|uh|closing time|closing out|end of (?:the )?day|here'?s my day|here is my day)\b[\s,:.–—-]*/i, '');
  }
  return s.replace(/[\s,;:.!–—-]+$/, '').trim() || part.trim();
}

/** "No wait", "I mean", "make that": the number after it replaces the one just said. */
const CORRECTION = /^(?:no wait|wait no|no no|no sorry|sorry|i mean|actually|correction|scratch that|no make that|make that|wait|oops|no)(?: |$)/;

/** A clause that is only an amount ("640", "forty five"), or null. */
function bareAmount(n: string): { value: number; approx: boolean } | null {
  const w = words(n);
  const q = readQty(w, 0);
  return q && q.value !== null && !q.article && q.end === w.length ? { value: q.value, approx: q.approx } : null;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export function parseReport(text: string): Report {
  const sold: Mutable<Sold>[] = [];
  const out: Mutable<RanOut>[] = [];
  const owes: Mutable<Owes>[] = [];
  const took: Mutable<TookIn>[] = [];
  const missed: Missed[] = [];
  let ctx: Kind | null = null;
  let correcting = false;
  for (const piece of pieces(text)) {
    const outsBefore = out.length;
    for (const part of splitPiece(piece, ctx)) {
      const said = tidy(part);
      const n = norm(part).replace(FILLER, '');
      // "…forty tacos. No wait, forty five": the last number said is replaced, not added.
      const corrects = CORRECTION.exec(n);
      if (corrects && !n.slice(corrects[0].length).trim()) { correcting = true; continue; }
      const amount = bareAmount(corrects ? n.slice(corrects[0].length) : n);
      const last = ctx === 'sold' ? sold[sold.length - 1] : ctx === 'owes' ? owes[owes.length - 1] : ctx === 'took' ? took[took.length - 1] : undefined;
      if (amount && last && (correcting || corrects || ('amount' in last && last.amount === null))) {
        if ('quantity' in last) last.quantity = amount.value; else last.amount = amount.value;
        last.approx = amount.approx;
        last.said = `${last.said}, ${said}`;
        correcting = false;
        continue;
      }
      correcting = false;
      const h = read(part, ctx, true);
      if (h.kind === 'sold') sold.push({ said, item: h.item, quantity: h.quantity, approx: h.approx, unit: h.unit });
      else if (h.kind === 'out') {
        out.push({ said, item: h.item, when: h.when });
        // "ran out of limes and cups around 5": the time is for the whole list.
        if (h.when) for (let i = outsBefore; i < out.length; i++) out[i]!.when ??= h.when;
      } else if (h.kind === 'owes') owes.push({ said, person: displayName(part, h.person), amount: h.amount, approx: h.approx });
      else if (h.kind === 'took') took.push({ said, amount: h.amount, approx: h.approx, label: h.label });
      else if (h.kind === 'missed') missed.push({ said });
      ctx = kindOf(h, ctx);
    }
  }
  return { sold, out, owes, took, missed };
}

/** A name as the owner wrote it ("McAllister", "Maria"), else with capitals. */
function displayName(raw: string, name: string): string {
  const pattern = name.split(' ').map((x) => x.replace(/[^a-z0-9]/g, '')).filter(Boolean).map((x) => (x === 'and' ? '(?:and|&)' : x)).join('[^A-Za-z0-9&]*?\\s*');
  const said = pattern ? new RegExp(`\\b${pattern}\\b`, 'i').exec(raw)?.[0] : undefined;
  if (said && /[A-Z]/.test(said)) return said;
  return name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
