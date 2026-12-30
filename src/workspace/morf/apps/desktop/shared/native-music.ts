// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/** Local desktop players. No account tokens cross the renderer bridge. */
export const MUSIC_PLAYERS = ['Music', 'Spotify'] as const;
export type MusicPlayer = (typeof MUSIC_PLAYERS)[number];
export const MUSIC_LABELS: Record<MusicPlayer, string> = { Music: 'Apple Music', Spotify: 'Spotify' };
export const MUSIC_CHANNELS = {
  setup: 'ws-music:setup',
  connect: 'ws-music:connect',
  disconnect: 'ws-music:disconnect',
  status: 'ws-music:status',
  command: 'ws-music:command',
  settings: 'ws-music:settings',
} as const;

export interface MusicPreferences {
  Music: boolean;
  Spotify: boolean;
  preferred: MusicPlayer;
}
export interface MusicSetup {
  supported: boolean;
  preferred: MusicPlayer;
  players: { player: MusicPlayer; installed: boolean; connected: boolean }[];
}
export interface MusicPlayback {
  player: MusicPlayer;
  state: 'playing' | 'paused' | 'stopped';
  track: string | null;
  artist: string | null;
  album: string | null;
  duration: number;
  position: number;
  volume: number;
  shuffle: boolean;
  repeat: 'off' | 'all' | 'one';
  /** The cover as a data: image, when the player gives one (Spotify; main fetches it from Spotify's image host). Apple Music gives none. */
  artwork?: string | null;
}
export type MusicCommand =
  | { kind: 'play' | 'pause' | 'playPause' | 'next' | 'previous' }
  | { kind: 'volume' | 'seek'; value: number }
  | { kind: 'shuffle'; value: boolean }
  | { kind: 'repeat'; value: 'off' | 'all' | 'one' }
  | { kind: 'playUri'; uri: string };
export type MusicResult =
  | { ok: true; playback: MusicPlayback }
  | {
      ok: false;
      code: 'UNSUPPORTED' | 'NOT_INSTALLED' | 'NOT_CONNECTED' | 'PERMISSION' | 'PLAYER_CLOSED' | 'INVALID' | 'FAILED';
      error: string;
    };
export interface NativeMusicBridge {
  setup(): Promise<MusicSetup>;
  connect(player: MusicPlayer): Promise<MusicResult>;
  disconnect(player: MusicPlayer): Promise<void>;
  status(player: MusicPlayer): Promise<MusicResult>;
  command(player: MusicPlayer, command: MusicCommand): Promise<MusicResult>;
  openSettings(): Promise<void>;
}
export const isMusicPlayer = (v: unknown): v is MusicPlayer => v === 'Music' || v === 'Spotify';
export function musicPreferences(v: unknown): MusicPreferences {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  return {
    Music: o.Music === true,
    Spotify: o.Spotify === true,
    preferred: isMusicPlayer(o.preferred) ? o.preferred : 'Music',
  };
}

/** Main validates again: a renderer or tool cannot smuggle arbitrary scripting commands. */
export function validMusicCommand(v: unknown, player: MusicPlayer): v is MusicCommand {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const c = v as Record<string, unknown>;
  switch (c.kind) {
    case 'play':
    case 'pause':
    case 'playPause':
    case 'next':
    case 'previous':
      return true;
    case 'volume':
      return typeof c.value === 'number' && Number.isInteger(c.value) && c.value >= 0 && c.value <= 100;
    case 'seek':
      return typeof c.value === 'number' && Number.isFinite(c.value) && c.value >= 0 && c.value <= 86400;
    case 'shuffle':
      return typeof c.value === 'boolean';
    case 'repeat':
      return c.value === 'off' || c.value === 'all' || (player === 'Music' && c.value === 'one');
    case 'playUri':
      return (
        player === 'Spotify' &&
        typeof c.uri === 'string' &&
        /^spotify:(track|album|playlist):[A-Za-z0-9]{22}$/.test(c.uri)
      );
    default:
      return false;
  }
}
