// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Spotify links for the Home player. A pasted link or URI becomes a kind and an id; the embed URL is
 * built from those two parts only, so nothing else from the pasted text ever reaches the frame.
 */
export type SpotifyKind = 'playlist' | 'album' | 'track' | 'artist' | 'episode' | 'show';

export interface SpotifyRef {
  readonly kind: SpotifyKind;
  readonly id: string;
}

const KINDS = 'playlist|album|track|artist|episode|show';
const URL_RE = new RegExp(`^https://open\\.spotify\\.com/(?:intl-[a-z]{2,3}(?:-[a-z]{2,4})?/)?(${KINDS})/([A-Za-z0-9]{22})(?:[/?#].*)?$`);
const URI_RE = new RegExp(`^spotify:(${KINDS}):([A-Za-z0-9]{22})$`);

export function parseSpotifyLink(input: string): SpotifyRef | null {
  const text = input.trim();
  const m = URL_RE.exec(text) ?? URI_RE.exec(text);
  return m ? { kind: m[1] as SpotifyKind, id: m[2]! } : null;
}

export function spotifyEmbedUrl(ref: SpotifyRef): string {
  return `https://open.spotify.com/embed/${ref.kind}/${ref.id}?utm_source=generator&theme=0`;
}

const KEY = 'wholestack.home.spotify.v1';

export function loadSpotify(): SpotifyRef | null {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(KEY) : null;
    if (!raw) return null;
    const j = JSON.parse(raw) as { kind?: unknown; id?: unknown };
    return typeof j.kind === 'string' && typeof j.id === 'string' ? parseSpotifyLink(`spotify:${j.kind}:${j.id}`) : null;
  } catch {
    return null;
  }
}

export function saveSpotify(ref: SpotifyRef | null): void {
  try {
    if (ref) window.localStorage.setItem(KEY, JSON.stringify(ref));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the player still works for this session.
  }
}

const RECENT_KEY = 'wholestack.home.spotify.recent.v1';
const RECENT_MAX = 5;

/** The last few things played here, newest first, so switching back is one click. */
export function loadRecents(): SpotifyRef[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(RECENT_KEY) : null;
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list
      .map((x) => (x && typeof x === 'object' ? parseSpotifyLink(`spotify:${String((x as { kind?: unknown }).kind)}:${String((x as { id?: unknown }).id)}`) : null))
      .filter((x): x is SpotifyRef => x !== null)
      .slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}

export function pushRecent(ref: SpotifyRef): SpotifyRef[] {
  const next = [ref, ...loadRecents().filter((r) => !(r.kind === ref.kind && r.id === ref.id))].slice(0, RECENT_MAX);
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: the list still shows for this session.
  }
  return next;
}
