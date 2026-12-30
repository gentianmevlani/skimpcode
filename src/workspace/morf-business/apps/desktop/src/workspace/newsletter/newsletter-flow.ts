/**
 * The Newsletter maker's words for Morf (owner, 2026-11-15): what Morf is asked to draft on the owner's AI plan, as one
 * branded email newsletter on the board. Morf uses only the facts the owner gave; the footer (unsubscribe, name and
 * address) is never Morf's to write, because Mail's send adds it to every email. Pure.
 */
import { factLines } from './comms-flow';

/** The topics offered first; the owner can type any other. */
export const NEWSLETTER_TOPICS = ["What's new", 'This season', 'Tips for customers', 'A thank-you'] as const;

export interface NewsletterAsk {
  readonly businessName: string;
  /** What kind of business, in the owner's words ("taqueria"), or null. */
  readonly kind: string | null;
  /** The brand's colour (#rrggbb), or null. */
  readonly accent: string | null;
  readonly topic: string;
  /** What the owner wants in it, in their words: new hours, a special, an event. */
  readonly facts: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

export function newsletterPrompt(a: NewsletterAsk): string {
  const name = a.businessName.trim() || 'the business';
  const facts = factLines(a.facts);
  return [
    `An email newsletter from ${name}${a.kind ? ` (${a.kind.trim()})` : ''} to its customers. Topic: ${a.topic.trim() || "What's new"}.`,
    facts
      ? `Use these facts from the owner, and no others: no made-up prices, dates, offers, people or quotes.\n${facts}`
      : 'The owner gave no facts: write it warmly around the topic, and invent no prices, dates, offers, people or quotes.',
    `Write it the way the owner would: plain, friendly and short (250 to 400 words), with a headline, two or three short sections and a sign-off from ${name}.`,
    `Lay it out as one email column about 600px wide on white${a.accent && HEX.test(a.accent) ? `, with ${a.accent} as the brand colour for the headline and rules` : ''}.`,
    'No photos, image links or icons from the web. No unsubscribe line and no mailing address: those are added when it is sent.',
  ].join('\n\n');
}

/** A picture for the newsletter: only made where the owner has their own OpenAI key (the Canvas says so). */
export const newsletterPicturePrompt = (a: Pick<NewsletterAsk, 'businessName' | 'kind' | 'topic'>): string =>
  `A warm, simple header picture for ${a.businessName.trim() || 'a small business'}${a.kind ? ` (${a.kind.trim()})` : ''}'s customer newsletter about ${a.topic.trim() || "what's new"}. No words or letters in the picture.`;
