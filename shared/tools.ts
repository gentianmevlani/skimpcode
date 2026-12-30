/** What Home › Tools and main say to each other about the component folder and Railway. */
import type { InspirationId } from './feeds/inspiration-sites.js';

export interface SavedComponent { readonly id: string; readonly name: string; readonly site: InspirationId | null; readonly url?: string; /** Why only a link was kept. */ readonly note?: string; readonly savedAt: number; readonly files: readonly string[] }

export interface RailwaySite { readonly projectId: string; readonly name: string; readonly url?: string; readonly at?: number; readonly state: 'building' | 'live' | 'failed' | 'stopped'; readonly log?: string }
export interface RailwayStatus {
  readonly installed: boolean;
  /** Null while signed out. */
  readonly workspaces: readonly { readonly id: string; readonly name: string }[] | null;
  /** `settings`: names from the project's .env files. Their values stay in main. */
  readonly needs: { readonly database: boolean; readonly settings: readonly string[] };
  readonly site: RailwaySite | null;
  /** The step under way. */
  readonly doing: string | null;
}

/** A web address on Railway, and what to enter where the domain was bought. */
export interface RailwayDomain { readonly domain: string; readonly own: boolean; readonly ready: boolean; readonly records: readonly { readonly type: string; readonly name: string; readonly value: string; readonly done: boolean }[] }

export interface WeeklyPick { readonly site: InspirationId; readonly title: string; readonly url: string; readonly kind: string }
export interface WeeklyPicks { /** The Friday they were picked for, as YYYY-MM-DD. */ readonly friday: string; readonly picks: readonly WeeklyPick[] }

/** What a page looks like, measured from the page itself. */
export interface PageLook { readonly url: string; readonly colors: { readonly backgrounds: readonly string[]; readonly text: readonly string[]; readonly accents: readonly string[] }; readonly fonts: { readonly body: string; readonly headings: string }; readonly sizes: Readonly<Record<string, string>>; readonly corners: readonly string[]; readonly shadows: readonly string[]; readonly spacing: readonly string[]; readonly width: string }

export interface ModelInfo { readonly id: string; readonly name: string; readonly maker: string; readonly at: number; /** Dollars per million tokens. */ readonly input: number; readonly output: number; readonly context: number; readonly sees: boolean; readonly tools: boolean }
export interface SpaceInfo { readonly id: string; readonly title: string; readonly about: string; readonly emoji: string; readonly from: string; readonly to: string; readonly likes: number }
/** A public page as a stranger sees it. Pictures are data addresses. */
export interface LaunchReport { readonly url: string; readonly host: string; readonly title: string; readonly description: string; readonly desktop: string; readonly phone: string; readonly picture: string | null; readonly firstMs: number; readonly bytes: number; readonly requests: number; readonly problems: readonly string[] }
/** One coding harness: the share of tasks it solved, the range that share is sure to be in, and what a task took. Tied harnesses share a rank. */
export interface HarnessRank { readonly id: string; readonly name: string; readonly maker: string; readonly rank: number; readonly solved: number; readonly low: number; readonly high: number; /** Dollars a task. */ readonly cost: number; readonly minutes: number; readonly logo?: string }
export interface HarnessBoard { readonly url: string; readonly models: readonly string[]; readonly items: readonly HarnessRank[] }
