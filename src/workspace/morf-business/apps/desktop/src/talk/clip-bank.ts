/**
 * Every line Morf can say aloud is a clip rendered once by scripts/generate-onboarding-voice.mjs (ElevenLabs, his voice,
 * eleven_v3). At run time he plays clips only: a line with no clip is shown as text, never synthesised.
 */
import VOICE_LINES from '../../scripts/onboarding-voice-lines.json';

/** The talk lines, by id. Their text is the clip's text, word for word. */
export const TALK_LINES = {
  'talk-open-wish': "What's one thing you wish you knew?",
  'talk-open-yesterday': 'Walk me through yesterday.',
  'talk-ask-who-paid': 'Who paid you?',
  'talk-ask-how-much': 'How much was it?',
  'talk-ask-still-owe': 'Anyone still owe you?',
  'talk-ask-who-owes': 'Who owes it?',
  'talk-ask-bought': 'What did you buy for it?',
  'talk-ask-how-many-sold': 'How many did you sell?',
  'talk-ask-what-sold': 'What did you sell?',
  'talk-ask-came-back': 'Who came back more than once?',
  'talk-ask-running-low': "What's running low?",
  'talk-ask-how-many-left': 'How many are left?',
  'talk-react-got-it': 'Got it.',
  'talk-react-good-day': "That's a good day.",
  'talk-react-show-me': 'Show me.',
  'talk-react-confirm': 'Did I get that right?',
  'talk-react-fixed': 'Fixed it.',
  'talk-answer-ready': "Here's what I've got.",
  'talk-closest-owes': 'Closest I can do is who owes you.',
  'talk-closest-best': 'Closest I can do is what sells best.',
  'talk-closest-made': 'Closest I can do is what you made.',
  'talk-closest-regulars': 'Closest I can do is your regulars.',
  'talk-closest-low': "Closest I can do is what you're low on.",
  'talk-pick': "Pick one of these and I'll work it out.",
} as const;

export type TalkClipId = keyof typeof TALK_LINES;

const BY_TEXT = new Map<string, string>((VOICE_LINES as { id: string; text: string }[]).map((l) => [l.text, l.id]));

/** Lines that carry the owner's own words speak their generic clip; the screen shows the specific text. */
const GENERIC: readonly (readonly [RegExp, string])[] = [[/^What does .+ do, in a few words\?$/, 'iv-business-kind']];

/** The clip that says this exact line, or null when Morf has none (shown as text only). */
export function clipForLine(text: string): string | null {
  const exact = BY_TEXT.get(text);
  if (exact) return exact;
  for (const [pattern, id] of GENERIC) if (pattern.test(text)) return id;
  return null;
}
