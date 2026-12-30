/**
 * Whether the owner asked for their job photos: "add job photos", "here are today's photos", "show the photos for the
 * Civic". A question ("what photos do I have") is never one, nor is anything about money or the schedule.
 */
const PHOTO = /\b(?:photos?|pictures?|pics?)\b/;
const QUESTION = /^(?:what|who|how|when|where|why|which|did|do|does|is|are|was|were|can you tell)\b/;
const MONEY_OR_TIME = /\b(?:cost|costs|price|priced|owe|owed|owes|invoice|invoices|paid|pay|bill|billed|quote|estimate|total|schedule|scheduled|due|promised|late|deadline|calendar|appointment)\b/;

export function jobPhotosRequest(words: string): boolean {
  const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!said || QUESTION.test(said) || MONEY_OR_TIME.test(said)) return false;
  return PHOTO.test(said);
}

/** The job a request names ("show the photos for the Civic" gives "civic"), or null. */
export function jobPhotosFocus(words: string): string | null {
  const said = words.trim().toLowerCase().replace(/\s+/g, ' ');
  const m = said.match(/\b(?:photos?|pictures?|pics?)\b.*?\b(?:for|of|on|from)\s+(?:the\s+|my\s+|a\s+)?(.+?)[.!?]*$/);
  const name = m?.[1]?.replace(/\s+(?:job|work order|please)$/, '').trim();
  return name && !/^(?:today|yesterday|now|this|that)$/.test(name) ? name : null;
}
