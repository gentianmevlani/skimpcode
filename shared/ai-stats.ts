/**
 * Live AI Stats across every major modality (TTS, Speech-to-Text, Text-to-Video, Image-to-Video,
 * Text-to-Image, Image Editing, and Music) fetched live from public leaderboards.
 * Language models (Frontier, Open-weight, Coding Elo, Price-vs-Age) come from OpenRouter live;
 * Coding Harnesses come from Hugging Face Harness Leaderboard live.
 */

export type MediaBoardId =
  | 'tts'
  | 'stt'
  | 't2v'
  | 'i2v'
  | 't2i'
  | 'image-edit'
  | 'music';

export interface MediaStatRow {
  readonly id: string;
  readonly rank: number;
  readonly name: string;
  readonly creator: string;
  /** Primary ranking score: Elo for arenas, or AA-WER (%) for Speech-to-Text. */
  readonly score: number;
  readonly ciLow?: number | null;
  readonly ciHigh?: number | null;
  readonly appearances?: number | null;
  readonly openWeights: boolean;
  /** Human-formatted price string (e.g. "$14.76 / min", "$1.68 / 1k min"). */
  readonly priceLabel?: string | null;
  /** Extra modality metric (e.g. "36× speed" for ASR or "8 voices" for TTS). */
  readonly detail?: string | null;
  readonly released?: string | null;
}

export interface MediaStatBoard {
  readonly id: MediaBoardId;
  readonly title: string;
  readonly shortTitle: string;
  readonly subtitle: string;
  readonly group: 'voice' | 'video' | 'image' | 'music';
  readonly metricLabel: string;
  /** True for Elo (higher is better), false for Word Error Rate % (lower is better). */
  readonly higherIsBetter: boolean;
  readonly sourceName: string;
  readonly sourceUrl: string;
  readonly updatedAt: number;
  readonly items: readonly MediaStatRow[];
  readonly error?: string | null;
}

export interface AiStatsSnapshot {
  readonly fetchedAt: number;
  readonly boards: readonly MediaStatBoard[];
}
