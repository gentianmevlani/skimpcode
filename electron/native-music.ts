/** Native Apple Events, with opt-in setup and a fixed JXA program; all values travel through argv. */
import {
  MUSIC_CHANNELS as C,
  MUSIC_LABELS,
  MUSIC_PLAYERS,
  isMusicPlayer,
  musicPreferences,
  validMusicCommand,
  type MusicPlayback,
  type MusicPlayer,
  type MusicPreferences,
  type MusicResult,
  type MusicSetup,
} from '../shared/native-music.js';
export interface RunResult { readonly ok: boolean; readonly stdout: string; readonly error?: string }

const BUNDLES: Record<MusicPlayer, string> = { Music: 'com.apple.Music', Spotify: 'com.spotify.client' };
/** Launch Services lookup only: no app activation, playback read, or Automation prompt. */
export const MUSIC_INSTALL_SCRIPT = `
ObjC.import('AppKit');
function run(argv) {
  return $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(argv[0]).isNil() ? 'missing' : 'installed';
}
`;
export const MUSIC_SCRIPT = `
function run(argv) {
  var request = JSON.parse(argv[0]);
  var spotify = request.player === 'Spotify';
  var app = Application(spotify ? 'com.spotify.client' : 'com.apple.Music');
  if (!app.running()) return JSON.stringify({ closed: true });
  var c = request.command;
  if (c) {
    switch (c.kind) {
      case 'play': app.play(); break;
      case 'pause': app.pause(); break;
      case 'playPause': app.playpause(); break;
      case 'next': app.nextTrack(); break;
      case 'previous': app.previousTrack(); break;
      case 'volume': app.soundVolume = c.value; break;
      case 'seek':
        var length = app.currentTrack.duration() / (spotify ? 1000 : 1);
        if (c.value > length) throw new Error('Seek position exceeds the track length.');
        app.playerPosition = c.value; break;
      case 'shuffle':
        if (spotify) app.shuffling = c.value; else app.shuffleEnabled = c.value;
        break;
      case 'repeat':
        if (spotify) app.repeating = c.value === 'all'; else app.songRepeat = c.value;
        break;
      case 'playUri': app.playTrack(c.uri); break;
    }
  }
  var state = app.playerState();
  var result = { state: state, volume: app.soundVolume(), position: 0, duration: 0,
    shuffle: spotify ? app.shuffling() : app.shuffleEnabled(),
    repeat: spotify ? (app.repeating() ? 'all' : 'off') : app.songRepeat(),
    track: null, artist: null, album: null };
  if (state === 'playing' || state === 'paused') {
    var track = app.currentTrack;
    result.track = track.name(); result.artist = track.artist(); result.album = track.album();
    result.duration = track.duration() / (spotify ? 1000 : 1);
    result.position = app.playerPosition();
    if (spotify) { try { result.artwork = track.artworkUrl(); } catch (e) {} }
  }
  return JSON.stringify(result);
}
`;

interface MusicDeps {
  platform: string;
  run(cmd: string, args: readonly string[], opts?: { timeoutMs?: number }): Promise<RunResult>;
  load(): unknown;
  save(prefs: MusicPreferences): void;
  /** Fetches a cover the player named. Main's default uses fetch; tests pass their own. */
  fetchImage?(url: string): Promise<{ type: string; bytes: Uint8Array } | null>;
}

const COVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const COVER_MAX = 1024 * 1024;
/** Spotify's cover, fetched here in main: the page's CSP admits data: images, never a player's image host. */
async function fetchCover(url: string): Promise<{ type: string; bytes: Uint8Array } | null> {
  const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2500) });
  const type = (r.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!r.ok || !COVER_TYPES.has(type)) return null;
  const bytes = new Uint8Array(await r.arrayBuffer());
  return bytes.byteLength <= COVER_MAX ? { type, bytes } : null;
}
const fail = (code: Extract<MusicResult, { ok: false }>['code'], error: string): MusicResult => ({
  ok: false,
  code,
  error,
});
const text = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, 1000).trim() || null : null);
/** Only Spotify's own image host, over https: the card never loads an address a player script made up. */
const ARTWORK_HOST = /^https:\/\/([a-z0-9-]+\.)*scdn\.co\/[^\s"'<>]+$/i;
export const artworkUrl = (v: unknown): string | null =>
  typeof v === 'string' && v.length <= 500 && ARTWORK_HOST.test(v.trim()) ? v.trim() : null;
const number = (v: unknown, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 0;

export function parseMusicPlayback(raw: string, player: MusicPlayer): MusicResult {
  try {
    const o = JSON.parse(raw);
    if (o?.closed === true) return fail('PLAYER_CLOSED', `Open ${MUSIC_LABELS[player]} on this Mac, then try again.`);
    if (
      !o ||
      !['playing', 'paused', 'stopped'].includes(o.state) ||
      typeof o.volume !== 'number' ||
      !Number.isFinite(o.volume)
    )
      throw new Error();
    const duration = number(o.duration, 86400);
    const playback: MusicPlayback = {
      player,
      state: o.state,
      track: text(o.track),
      artist: text(o.artist),
      album: text(o.album),
      duration,
      position: Math.min(duration, number(o.position, 86400)),
      volume: number(o.volume, 100),
      shuffle: o.shuffle === true,
      repeat: o.repeat === 'all' || (player === 'Music' && o.repeat === 'one') ? o.repeat : 'off',
      artwork: player === 'Spotify' ? artworkUrl(o.artwork) : null,
    };
    return { ok: true, playback };
  } catch {
    return fail('FAILED', `${MUSIC_LABELS[player]} returned an unreadable player status.`);
  }
}

export class NativeMusic {
  private pending: Promise<unknown> = Promise.resolve();
  /** The last cover, so a status read every few seconds fetches each record's cover once. */
  private cover: { url: string; data: string | null } | null = null;
  constructor(private readonly deps: MusicDeps) {}
  private queue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.pending.then(run);
    this.pending = next.catch(() => undefined);
    return next;
  }
  private async installed(player: MusicPlayer): Promise<boolean> {
    const r = await this.deps.run('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      '-e',
      MUSIC_INSTALL_SCRIPT,
      BUNDLES[player],
    ]);
    return r.ok && r.stdout.trim() === 'installed';
  }
  async setup(): Promise<MusicSetup> {
    const prefs = musicPreferences(this.deps.load());
    const supported = this.deps.platform === 'darwin';
    return {
      supported,
      preferred: prefs.preferred,
      players: await Promise.all(
        MUSIC_PLAYERS.map(async (player) => ({
          player,
          installed: supported && (await this.installed(player)),
          connected: supported && prefs[player],
        })),
      ),
    };
  }
  connect(player: unknown): Promise<MusicResult> {
    return this.queue(async () => {
      if (this.deps.platform !== 'darwin') return fail('UNSUPPORTED', 'Native music needs macOS.');
      if (!isMusicPlayer(player)) return fail('INVALID', 'Choose Apple Music or Spotify.');
      if (!(await this.installed(player)))
        return fail('NOT_INSTALLED', `Install ${MUSIC_LABELS[player]} on this Mac first.`);
      const opened = await this.deps.run('/usr/bin/open', ['-g', '-b', BUNDLES[player]], { timeoutMs: 5000 });
      if (!opened.ok) return fail('FAILED', `${MUSIC_LABELS[player]} could not be opened.`);
      // Only an explicit Connect may launch a player or trigger the system Automation prompt.
      const result = await this.read(player, undefined, 30000);
      if (result.ok) this.deps.save({ ...musicPreferences(this.deps.load()), [player]: true, preferred: player });
      return result;
    });
  }
  disconnect(player: unknown): Promise<void> {
    return this.queue(async () => {
      if (!isMusicPlayer(player)) throw new Error('Choose Apple Music or Spotify.');
      this.deps.save({ ...musicPreferences(this.deps.load()), [player]: false });
    });
  }
  status(player: unknown): Promise<MusicResult> {
    return this.request(player);
  }
  command(player: unknown, command: unknown): Promise<MusicResult> {
    if (!isMusicPlayer(player) || !validMusicCommand(command, player))
      return Promise.resolve(fail('INVALID', 'Invalid music command.'));
    return this.request(player, command);
  }
  private request(player: unknown, command?: unknown): Promise<MusicResult> {
    return this.queue(async () => {
      if (this.deps.platform !== 'darwin') return fail('UNSUPPORTED', 'Native music needs macOS.');
      if (!isMusicPlayer(player)) return fail('INVALID', 'Choose Apple Music or Spotify.');
      if (!musicPreferences(this.deps.load())[player])
        return fail('NOT_CONNECTED', `Connect ${MUSIC_LABELS[player]} in Settings → Music first.`);
      return this.read(player, command);
    });
  }
  private async read(player: MusicPlayer, command?: unknown, timeoutMs = 3000): Promise<MusicResult> {
    const r = await this.deps.run(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', MUSIC_SCRIPT, JSON.stringify({ player, command })],
      { timeoutMs },
    );
    if (!r.ok) {
      if (/-1743|not authorized|not permitted to send Apple events/i.test(r.error ?? '')) {
        return fail(
          'PERMISSION',
          `Allow SkimpCode to control ${MUSIC_LABELS[player]} in System Settings → Privacy & Security → Automation, then reconnect.`,
        );
      }
      return fail('FAILED', `${MUSIC_LABELS[player]} did not respond. Open the app and try again.`);
    }
    const result = parseMusicPlayback(r.stdout, player);
    if (result.ok && result.playback.artwork) result.playback.artwork = await this.coverData(result.playback.artwork);
    return result;
  }
  /** The cover as a data: URL, or null when it cannot be had; a missing cover never fails the read. */
  private async coverData(url: string): Promise<string | null> {
    if (this.cover?.url === url) return this.cover.data;
    let data: string | null = null;
    try {
      const image = await (this.deps.fetchImage ?? fetchCover)(url);
      if (image && COVER_TYPES.has(image.type) && image.bytes.byteLength <= COVER_MAX)
        data = `data:${image.type};base64,${Buffer.from(image.bytes).toString('base64')}`;
    } catch {
      /* offline or slow: the card draws its own cover */
    }
    this.cover = { url, data };
    return data;
  }
}

/** The caller supplies main's existing trusted-frame IPC wrapper. */
export function registerNativeMusicHandlers(
  handle: (channel: string, fn: (...args: unknown[]) => unknown) => void,
  music: NativeMusic,
  openSettings: () => Promise<void>,
): void {
  handle(C.setup, () => music.setup());
  handle(C.connect, (player) => music.connect(player));
  handle(C.disconnect, (player) => music.disconnect(player));
  handle(C.status, (player) => music.status(player));
  handle(C.command, (player, command) => music.command(player, command));
  handle(C.settings, openSettings);
}
