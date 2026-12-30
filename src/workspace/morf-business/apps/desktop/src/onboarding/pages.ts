import type { PageLine } from './spoken-words';

export type PageId = 'about' | 'track' | 'texts' | 'website' | 'learn' | 'starter' | 'team' | 'look' | 'shortcut' | 'numbers' | 'ask' | 'done';

/** Where Morf stands on a page he stands on. Each one differs from the last, so turning the page carries him there. */
export type MorfSpot = 'right' | 'left';

export interface OnboardingPageDef<Id extends string = PageId> extends PageLine {
  readonly id: Id;
  /** The rendered line that says the page's words (scripts/onboarding-voice-lines.json); its own id when unchanged. */
  readonly clip: string;
  /** On a 'morf' page, which side of the words Morf stands. */
  readonly spot?: MorfSpot;
  /**
   * 'morf': Morf stands beside the words, as on the welcome, and the page's few controls sit under them.
   * 'board': Morf morphs into a board where he stood, holding the page's choices or preview.
   */
  readonly scene: 'morf' | 'board';
  /** The forward button's words. */
  readonly next: string;
}

/**
 * The pages after the welcome, in order (owner, 2026-11-12: the onboarding leads into how Morf works now). The owner
 * says what the business is, in their own words, and how they keep track; Morf proposes the look made for that kind of
 * business and shows it; the numbers come from Square, a sample of their type or nothing yet; they ask a first
 * question, and Morf morphs into its answer on their desktop. Interests, tools, the AI plan, Mac permissions and the
 * tour video are no longer pages: the desktop asks for each where it is needed, and the tour showed screens since retired.
 * Headlines stay short so every page can use the welcome's type size. Each clip is rendered by
 * generate-onboarding-voice.mjs from scripts/onboarding-voice-lines.json; a clip not rendered yet leaves the page quiet,
 * its words appearing at a speaking pace.
 */
export const ONBOARDING_PAGES: readonly OnboardingPageDef[] = [
  // Owner, 2026-11-15: sign up first (the account card), then the accounts, the texts, their website, anything to read, the business in
  // their words, the starter questions only when nothing came in, the team, the look, how to find Morf, done. No
  // "Bring your numbers" or "Ask me something" page: the numbers come from the accounts, and Morf asks by himself.
  {
    // Owner, 2026-11-15: sign in to the accounts the owner has, instead of ticking which ones they use; None when starting
    // fresh. Its id stays 'track' (what it answers is still how the business keeps track). New words, so no clip yet.
    id: 'track',
    clip: 'accounts',
    scene: 'morf',
    spot: 'left',
    headline: 'Sign in to your accounts.',
    lede: 'I read your sales, invoices and customers from them, read only. Starting fresh? Pick None.',
    next: 'Continue',
  },
  {
    // Owner, 2026-11-15: set up the texts Morf follows (src/messages) right after the accounts. No clip rendered yet.
    id: 'texts',
    clip: 'texts',
    scene: 'morf',
    spot: 'right',
    headline: 'Where do customers text you?',
    lede: 'I follow your texts, so nothing slips: who’s waiting, what to bill, who still owes.',
    next: 'Continue',
  },
  {
    // Owner, 2026-11-15: their website, if they have one; Morf reads it and the desktop takes on their brand. No clip yet.
    id: 'website',
    clip: 'website',
    scene: 'morf',
    spot: 'left',
    headline: 'Do you have a website?',
    lede: 'Type it in and I’ll read it: what you sell, your prices, hours, logo and colors.',
    next: 'Continue',
  },
  {
    // Owner, 2026-11-15: for everyone, whatever they signed in to. No clip rendered yet.
    id: 'learn',
    clip: 'learn',
    scene: 'morf',
    spot: 'right',
    headline: 'Show me how it works.',
    lede: 'Documents, tax returns, whiteboard photos, invoices: anything that shows how your business runs.',
    next: 'Continue',
  },
  {
    id: 'about',
    clip: 'about',
    scene: 'morf',
    spot: 'left',
    headline: 'Tell me about your business.',
    lede: 'Your first name, and what you run, in your own words.',
    next: 'Continue',
  },
  {
    // Owner, 2026-11-15: nothing signed in to and nothing brought in, a few more questions so the owner still lands on at
    // least one piece of software made for them. Shown only then (pageShown). No clip rendered yet.
    id: 'starter',
    clip: 'starter',
    scene: 'morf',
    spot: 'right',
    headline: "Let's build your first screen.",
    lede: 'Two quick answers, and I build it for you, ready when you land.',
    next: 'Continue',
  },
  {
    // Owner, 2026-11-14: just you, or a team. No clip rendered yet: the words appear at a speaking pace.
    id: 'team',
    clip: 'just-you',
    scene: 'morf',
    spot: 'left',
    headline: 'Is it just you?',
    lede: 'Or do people work with you? I can set up a screen just for them.',
    next: 'Continue',
  },
  {
    id: 'look',
    clip: 'your-look',
    scene: 'board',
    headline: "Here's your look.",
    lede: 'I picked it for your kind of business. Keep it, or try another.',
    next: 'Use this look',
  },
  {
    // Owner, 2026-11-15: before the desktop, how to reach Morf from anywhere. No clip rendered yet.
    id: 'shortcut',
    clip: 'find-me',
    scene: 'morf',
    spot: 'right',
    headline: "Here's how to find me.",
    lede: 'Press Option and Space anywhere on your Mac, or click my icon in the menu bar.',
    next: 'Continue',
  },
  {
    id: 'done',
    clip: 'done',
    scene: 'morf',
    spot: 'left',
    headline: "You're all set.",
    lede: 'Ask me anything, any time, with Option-Space. Every card I make waits in Edit Widgets, under Made by SkimpCode.',
    next: 'Go to my desktop',
  },
];

/**
 * The first thing after the welcome (owner, 2026-11-14): sign in with the ChatGPT or Claude plan the owner already has.
 * That plan does Morf's heavy work, and for a new business it takes over from WholeStack's first version to build,
 * put online and polish the real software. Gemini and OpenRouter stay in Settings, off this page.
 */
export const PLAN_PAGE: OnboardingPageDef<'plan'> = {
  id: 'plan',
  clip: 'plan',
  scene: 'morf',
  spot: 'left',
  headline: 'Sign in to your AI.',
  lede: 'Use the ChatGPT or Claude plan you already have. It does the heavy lifting for me.',
  next: 'Continue',
};

/** The pages a new business sees instead (owner, 2026-11-14): no numbers to bring and nothing to ask about yet. */
export type NewPageId = 'start' | 'idea' | 'site-look' | 'site' | 'site-done';

/**
 * The first question, asked of everyone after the welcome: starting a business, or running one. Running goes on to
 * ONBOARDING_PAGES as before; new goes to NEW_BUSINESS_PAGES, where Morf makes the business's software from three
 * answers and a look. None of these has a rendered clip yet, so they are quiet and their words appear at a speaking pace.
 */
export const START_PAGE: OnboardingPageDef<NewPageId> = {
  id: 'start',
  clip: 'start',
  scene: 'morf',
  spot: 'right',
  headline: 'Where are you starting?',
  lede: 'Pick one. You can change your mind later.',
  next: 'Continue',
};

export const NEW_BUSINESS_PAGES: readonly OnboardingPageDef<NewPageId>[] = [
  {
    id: 'idea',
    clip: 'idea',
    scene: 'morf',
    spot: 'right',
    headline: "What's the business?",
    lede: 'Its name, what it does, and where. A working name is fine.',
    next: 'Continue',
  },
  {
    id: 'site-look',
    clip: 'site-look',
    scene: 'board',
    headline: 'Pick a look.',
    lede: 'Three to choose from. You can change it any time.',
    next: 'Make my page',
  },
  {
    id: 'site',
    clip: 'site',
    scene: 'board',
    headline: 'Here it is.',
    lede: 'Made just now, from what you told me.',
    next: 'Keep it',
  },
  {
    id: 'site-done',
    clip: 'site-done',
    scene: 'morf',
    spot: 'left',
    headline: "It's yours.",
    lede: 'Find it any time under Software, in the corner of your desktop next to Settings.',
    next: 'Go to my desktop',
  },
];

const VOICE_DIR = './assets/morf/onboarding/voice';
export const voiceClip = (id: string): string => `${VOICE_DIR}/${id}.mp3`;
export const voiceTimings = (id: string): string => `${VOICE_DIR}/${id}.json`;

/** The old tour video (it showed screens since retired): no longer a step; OnboardingDemo still plays it where asked. */
export const DEMO_VIDEO = './assets/morf/onboarding/demo.mp4';
export const DEMO_POSTER = './assets/morf/onboarding/demo-poster.webp';
