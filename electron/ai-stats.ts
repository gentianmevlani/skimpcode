/**
 * Live multi-modality AI leaderboard fetcher for Home › Stats.
 * Pulls directly from Artificial Analysis's public overall leaderboards (TTS, Speech-to-Text ASR,
 * Text-to-Video, Image-to-Video, Text-to-Image, Image Editing, and Music) with a 2-hour TTL,
 * disk-backed stale fallback per board, and `force: true` manual live refresh.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AiStatsSnapshot, MediaBoardId, MediaStatBoard, MediaStatRow } from '../shared/ai-stats.js';

const TTL_MS = 2 * 60 * 60 * 1000; // 2 hours: always fresh, gentle on upstream.
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

interface BoardSpec {
  readonly id: MediaBoardId;
  readonly title: string;
  readonly shortTitle: string;
  readonly subtitle: string;
  readonly group: MediaStatBoard['group'];
  readonly metricLabel: string;
  readonly higherIsBetter: boolean;
  readonly url: string;
  readonly parser: 'arena' | 'image' | 'stt';
}

export const MEDIA_BOARD_SPECS: readonly BoardSpec[] = [
  {
    id: 'tts',
    title: 'Text to speech',
    shortTitle: 'TTS',
    subtitle: 'People hear the same line from two voices and pick one, without knowing who made it.',
    group: 'voice',
    metricLabel: 'Elo',
    higherIsBetter: true,
    url: 'https://artificialanalysis.ai/text-to-speech/leaderboard',
    parser: 'arena',
  },
  {
    id: 'stt',
    title: 'Speech to text',
    shortTitle: 'Speech-to-Text',
    subtitle: 'The share of spoken words it writes down wrong, across several kinds of recording.',
    group: 'voice',
    metricLabel: 'WER',
    higherIsBetter: false,
    url: 'https://artificialanalysis.ai/speech-to-text',
    parser: 'stt',
  },
  {
    id: 't2v',
    title: 'Text to video',
    shortTitle: 'Text-to-Video',
    subtitle: 'People watch two videos made from one prompt and pick one, without knowing who made it.',
    group: 'video',
    metricLabel: 'Elo',
    higherIsBetter: true,
    url: 'https://artificialanalysis.ai/video/leaderboard/text-to-video',
    parser: 'arena',
  },
  {
    id: 'i2v',
    title: 'Image to video',
    shortTitle: 'Image-to-Video',
    subtitle: 'People watch two videos made from one picture and pick one, without knowing who made it.',
    group: 'video',
    metricLabel: 'Elo',
    higherIsBetter: true,
    url: 'https://artificialanalysis.ai/video/leaderboard/image-to-video',
    parser: 'arena',
  },
  {
    id: 't2i',
    title: 'Text to image',
    shortTitle: 'Text-to-Image',
    subtitle: 'People see two pictures made from one prompt and pick one, without knowing who made it.',
    group: 'image',
    metricLabel: 'Elo',
    higherIsBetter: true,
    url: 'https://artificialanalysis.ai/image/leaderboard/text-to-image',
    parser: 'image',
  },
  {
    id: 'image-edit',
    title: 'Image editing',
    shortTitle: 'Image Editing',
    subtitle: 'People see the same edit done twice and pick one, without knowing who made it.',
    group: 'image',
    metricLabel: 'Elo',
    higherIsBetter: true,
    url: 'https://artificialanalysis.ai/image/leaderboard/editing',
    parser: 'image',
  },
  {
    id: 'music',
    title: 'Music',
    shortTitle: 'Music',
    subtitle: 'People hear two tracks made from one prompt and pick one, without knowing who made it.',
    group: 'music',
    metricLabel: 'Elo',
    higherIsBetter: true,
    url: 'https://artificialanalysis.ai/music',
    parser: 'arena',
  },
];

/** Joins all Next.js App Router RSC flight payload strings embedded in an HTML document. */
export function extractNextFlight(html: string): string {
  const parts: string[] = [];
  for (const match of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) {
    try {
      parts.push(JSON.parse(`"${match[1]}"`) as string);
    } catch {
      // Skip malformed chunk
    }
  }
  return parts.join('');
}

/** Slices a balanced JSON object or array starting at `openIdx` while respecting JSON strings and escapes. */
export function sliceBalanced(text: string, openIdx: number, openCh: '{' | '[', closeCh: '}' | ']'): string | null {
  if (openIdx < 0 || text[openIdx] !== openCh) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
    } else if (ch === openCh) {
      depth += 1;
    } else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) return text.slice(openIdx, i + 1);
    }
  }
  return null;
}

const finite = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && v !== '' && Number.isFinite(n) ? n : null;
};

const formatDate = (raw: unknown): string | null => {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const s = raw.trim();
  const iso = /^(\d{4})-(\d{2})/.exec(s);
  if (!iso) return s.slice(0, 20);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const m = Number(iso[2]);
  return m >= 1 && m <= 12 ? `${months[m - 1]} ${iso[1]}` : s.slice(0, 10);
};

const formatUsd = (n: number): string => `$${n < 0.1 ? n.toFixed(3) : n < 100 ? n.toFixed(2) : n.toFixed(0)}`;

/** Parses Artificial Analysis Overall Arena leaderboards (TTS, Text-to-Video, Image-to-Video, Music). */
export function parseArenaBoard(html: string, kind: 'tts' | 't2v' | 'i2v' | 'music'): MediaStatRow[] {
  const flight = extractNextFlight(html);
  if (!flight) return [];
  let arrStr: string | null = null;
  // Overall scope is keyed by `null` in `[[null, [{formatted:...}]]]`; Music uses `"initialData":[{formatted:...}]`.
  const nullScope = flight.indexOf('[[null,[{"formatted":');
  if (nullScope >= 0) {
    arrStr = sliceBalanced(flight, nullScope + '[[null,'.length, '[', ']');
  }
  if (!arrStr) {
    const initial = flight.indexOf('"initialData":[{"formatted":');
    if (initial >= 0) arrStr = sliceBalanced(flight, initial + '"initialData":'.length, '[', ']');
  }
  if (!arrStr) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(arrStr);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: MediaStatRow[] = [];
  for (const row of rows) {
    const v = (row as { values?: Record<string, unknown>; formatted?: Record<string, unknown> } | null)?.values;
    if (!v || typeof v !== 'object') continue;
    const id = String(v.id ?? '').trim();
    const name = String(v.name ?? '').trim();
    const elo = finite(v.elo);
    if (!id || !name || elo === null || seen.has(id)) continue;
    seen.add(id);
    const creatorObj = v.creator as { name?: unknown } | null | undefined;
    const creator = String(creatorObj?.name ?? 'Unknown').trim() || 'Unknown';
    const ciDelta = finite(v.ciDelta);
    const ciLow = finite(v.ciLower) ?? (ciDelta !== null ? elo - ciDelta : null);
    const ciHigh = finite(v.ciUpper) ?? (ciDelta !== null ? elo + ciDelta : null);
    const appearances = finite(v.appearances);
    const openWeights = Boolean(v.openWeights === true || (typeof v.openWeightsUrl === 'string' && v.openWeightsUrl.trim()));

    let priceLabel: string | null = null;
    if (kind === 'tts') {
      const p = finite(v.pricePer1mCharacters);
      if (p !== null && p > 0) priceLabel = `${formatUsd(p)} / 1M chars`;
    } else if (kind === 't2v' || kind === 'i2v') {
      const p = finite(v.pricePerMinute);
      if (p !== null && p > 0) priceLabel = `${formatUsd(p)} / min`;
    }
    const voices = kind === 'tts' ? finite(v.voiceCount) : null;
    const detail = voices && voices > 0 ? `${voices} ${voices === 1 ? 'voice' : 'voices'}` : null;
    const storedRank = finite(v.storedRank);
    const formattedRank = finite((row as { formatted?: Record<string, unknown> }).formatted?.rank);

    out.push({
      id,
      rank: storedRank && storedRank > 0 ? storedRank : formattedRank && formattedRank > 0 ? formattedRank : out.length + 1,
      name: name.slice(0, 80),
      creator: creator.slice(0, 60),
      score: Math.round(elo * 10) / 10,
      ciLow: ciLow !== null ? Math.round(ciLow) : null,
      ciHigh: ciHigh !== null ? Math.round(ciHigh) : null,
      appearances: appearances !== null ? Math.round(appearances) : null,
      openWeights,
      priceLabel,
      detail,
      released: formatDate(v.releaseDate),
    });
  }
  return out.sort((a, b) => b.score - a.score).map((item, idx) => ({ ...item, rank: idx + 1 }));
}

/** Parses Artificial Analysis Image & Image Editing leaderboards (`source.data.{models, scopes}`). */
export function parseImageBoard(html: string): MediaStatRow[] {
  const flight = extractNextFlight(html);
  if (!flight) return [];
  const marker = '"source":{"data":{';
  const idx = flight.indexOf(marker);
  if (idx < 0) return [];
  const jsonStr = sliceBalanced(flight, idx + '"source":{"data":'.length, '{', '}');
  if (!jsonStr) return [];
  let data: { models?: unknown[]; scopes?: unknown[] };
  try {
    data = JSON.parse(jsonStr) as { models?: unknown[]; scopes?: unknown[] };
  } catch {
    return [];
  }
  if (!Array.isArray(data.models) || !Array.isArray(data.scopes)) return [];
  const overallScope = data.scopes.find((s) => Array.isArray(s) && s[0] === null) as [null, unknown[]] | undefined;
  const entries = Array.isArray(overallScope?.[1]) ? overallScope[1] : [];
  const seen = new Set<string>();
  const out: MediaStatRow[] = [];
  for (const entry of entries) {
    if (!Array.isArray(entry)) continue;
    const [modelIndex, rawElo, rawApps, rawCi, rawRanks] = entry as [unknown, unknown, unknown, unknown, unknown];
    const m = typeof modelIndex === 'number' ? (data.models[modelIndex] as Record<string, unknown> | undefined) : undefined;
    const elo = finite(rawElo);
    if (!m || elo === null) continue;
    const id = String(m.id ?? '').trim();
    const name = String(m.name ?? '').trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const creator = String((m.creator as { name?: unknown } | undefined)?.name ?? 'Unknown').trim() || 'Unknown';
    const ci = finite(rawCi);
    const apps = finite(rawApps);
    const price = finite(m.pricePer1kImages);
    const rankFromScope = Array.isArray(rawRanks) ? finite(rawRanks[0]) : null;
    out.push({
      id,
      rank: rankFromScope && rankFromScope > 0 ? rankFromScope : out.length + 1,
      name: name.slice(0, 80),
      creator: creator.slice(0, 60),
      score: Math.round(elo * 10) / 10,
      ciLow: ci !== null ? Math.round(elo - ci) : null,
      ciHigh: ci !== null ? Math.round(elo + ci) : null,
      appearances: apps !== null ? Math.round(apps) : null,
      openWeights: Boolean(typeof m.openWeightsUrl === 'string' && m.openWeightsUrl.trim()),
      priceLabel: price !== null && price > 0 ? `${formatUsd(price)} / 1k` : null,
      detail: null,
      released: formatDate(m.released ?? m.releaseDate),
    });
  }
  return out.sort((a, b) => b.score - a.score).map((item, idx) => ({ ...item, rank: idx + 1 }));
}

/** Parses Artificial Analysis Speech-to-Text (ASR) leaderboard, ranked by lowest AA-WER %. */
export function parseSpeechToTextBoard(html: string): MediaStatRow[] {
  const flight = extractNextFlight(html);
  if (!flight) return [];
  const idx = flight.indexOf('{"defaultSelected":[');
  if (idx < 0) return [];
  const jsonStr = sliceBalanced(flight, idx, '{', '}');
  if (!jsonStr) return [];
  let parsed: { defaultSelected?: unknown[] };
  try {
    parsed = JSON.parse(jsonStr) as { defaultSelected?: unknown[] };
  } catch {
    return [];
  }
  if (!Array.isArray(parsed.defaultSelected)) return [];
  const seen = new Set<string>();
  const out: MediaStatRow[] = [];
  for (const raw of parsed.defaultSelected) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const wer = finite(item.aaWerIndex);
    if (wer === null || wer <= 0 || wer >= 1) continue;
    const model = (item.model && typeof item.model === 'object' ? item.model : {}) as Record<string, unknown>;
    const id = String(model.id ?? item.id ?? '').trim();
    const name = String(item.displayName ?? item.name ?? model.name ?? '').trim();
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const creator = String((model.creator as { name?: unknown } | undefined)?.name ?? (item.host as { name?: unknown } | undefined)?.name ?? 'Unknown').trim() || 'Unknown';
    const price = finite(item.pricePer1kMinutes);
    const speed = finite((item.performance as { medianSpeedFactor?: unknown } | undefined)?.medianSpeedFactor);
    out.push({
      id,
      rank: 0,
      name: name.slice(0, 80),
      creator: creator.slice(0, 60),
      score: Math.round(wer * 10000) / 100, // e.g. 0.0158 -> 1.58 (%)
      ciLow: null,
      ciHigh: null,
      appearances: null,
      openWeights: Boolean(model.openWeights === true),
      priceLabel: price !== null && price > 0 ? `${formatUsd(price)} / 1k min` : null,
      detail: speed !== null && speed > 0 ? `${Math.round(speed)}× speed` : null,
      released: formatDate(model.releaseDate),
    });
  }
  // Lower WER % is better.
  return out.sort((a, b) => a.score - b.score).map((item, idx) => ({ ...item, rank: idx + 1 }));
}

function parseBySpec(spec: BoardSpec, html: string): MediaStatRow[] {
  if (spec.parser === 'image') return parseImageBoard(html);
  if (spec.parser === 'stt') return parseSpeechToTextBoard(html);
  return parseArenaBoard(html, spec.id as 'tts' | 't2v' | 'i2v' | 'music');
}

export function createAiStatsLive({
  dir,
  fetchFn = fetch,
}: {
  readonly dir: string;
  readonly fetchFn?: typeof fetch;
}): {
  readonly read: (force?: boolean) => Promise<AiStatsSnapshot>;
} {
  const cacheFile = join(dir, 'ai-stats-v1.json');
  let memory: AiStatsSnapshot | null = null;
  let inflight: Promise<AiStatsSnapshot> | null = null;

  const loadDisk = (): AiStatsSnapshot | null => {
    try {
      if (!existsSync(cacheFile)) return null;
      const parsed = JSON.parse(readFileSync(cacheFile, 'utf8')) as AiStatsSnapshot;
      if (parsed && typeof parsed.fetchedAt === 'number' && Array.isArray(parsed.boards)) return parsed;
    } catch {
      // Ignore corrupt cache
    }
    return null;
  };

  const saveDisk = (snap: AiStatsSnapshot): void => {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(cacheFile, JSON.stringify(snap), 'utf8');
    } catch {
      // Best-effort disk cache
    }
  };

  const fetchBoard = async (spec: BoardSpec, previous?: MediaStatBoard): Promise<MediaStatBoard> => {
    const now = Date.now();
    try {
      const res = await fetchFn(spec.url, {
        signal: AbortSignal.timeout(16_000),
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      const items = parseBySpec(spec, html);
      if (!items.length) throw new Error('Leaderboard layout changed or returned no rows.');
      return {
        id: spec.id,
        title: spec.title,
        shortTitle: spec.shortTitle,
        subtitle: spec.subtitle,
        group: spec.group,
        metricLabel: spec.metricLabel,
        higherIsBetter: spec.higherIsBetter,
        sourceName: 'Artificial Analysis',
        sourceUrl: spec.url,
        updatedAt: now,
        items,
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (previous && previous.items.length > 0) {
        return { ...previous, error: `Showing cached scores (live refresh failed: ${msg})` };
      }
      return {
        id: spec.id,
        title: spec.title,
        shortTitle: spec.shortTitle,
        subtitle: spec.subtitle,
        group: spec.group,
        metricLabel: spec.metricLabel,
        higherIsBetter: spec.higherIsBetter,
        sourceName: 'Artificial Analysis',
        sourceUrl: spec.url,
        updatedAt: now,
        items: [],
        error: `Could not reach Artificial Analysis (${msg}).`,
      };
    }
  };

  const read = async (force = false): Promise<AiStatsSnapshot> => {
    if (!memory) memory = loadDisk();
    if (!force && memory && Date.now() - memory.fetchedAt < TTL_MS && memory.boards.every((b) => b.items.length > 0)) {
      return memory;
    }
    if (!force && inflight) return inflight;
    const prevById = new Map((memory?.boards ?? []).map((b) => [b.id, b]));
    const job = Promise.all(MEDIA_BOARD_SPECS.map((spec) => fetchBoard(spec, prevById.get(spec.id)))).then((boards) => {
      const snap: AiStatsSnapshot = { fetchedAt: Date.now(), boards };
      memory = snap;
      if (boards.some((b) => b.items.length > 0)) saveDisk(snap);
      return snap;
    }).finally(() => {
      if (inflight === job) inflight = null;
    });
    inflight = job;
    return job;
  };

  return { read };
}
