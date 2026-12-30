// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
import { MUSIC_LABELS, type MusicCommand, type MusicPlayer, type NativeMusicBridge } from '../../shared/native-music';
import { parseSpotifyLink } from './spotify';

export interface MusicIntent {
  player?: MusicPlayer;
  command?: MusicCommand;
}

/** Explicit music phrases, shared by the typed thread and dictated requests. */
export function parseMusicIntent(raw: string): MusicIntent | null {
  const text = raw
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/^(?:(?:hey|ok|okay)[, ]+)?(?:morf|morph|zeta)[,:]?\s+/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
  const app = /\s+(?:on |in )?(spotify|apple music)$/i.exec(text);
  const player: MusicPlayer | undefined = app ? (app[1]!.toLowerCase() === 'spotify' ? 'Spotify' : 'Music') : undefined;
  const body = (app ? text.slice(0, app.index) : text).toLowerCase().trim();
  if (
    /^what(?:'s| is) (?:currently )?playing$/.test(body) ||
    /^(?:show|check) (?:my |the )?(?:current track|now playing)$/.test(body)
  )
    return { player };
  const simple: Record<string, MusicCommand> = {
    'play music': { kind: 'play' },
    'resume music': { kind: 'play' },
    'pause music': { kind: 'pause' },
    'skip this track': { kind: 'next' },
    'skip this song': { kind: 'next' },
    'next track': { kind: 'next' },
    'next song': { kind: 'next' },
    'previous track': { kind: 'previous' },
    'previous song': { kind: 'previous' },
  };
  if (Object.hasOwn(simple, body)) return { player, command: simple[body] };
  if (player && ['play', 'resume', 'pause', 'next', 'previous'].includes(body))
    return { player, command: { kind: body === 'resume' ? 'play' : (body as 'play' | 'pause' | 'next' | 'previous') } };
  const volume = /^(?:set )?(?:music |player )?volume to (\d{1,3})(?:\s*(?:%|percent))?$/.exec(body);
  if (volume && (player || /music |player /.test(body)) && Number(volume[1]) <= 100)
    return { player, command: { kind: 'volume', value: Number(volume[1]) } };
  const seek = /^seek (?:music )?to (\d+(?:\.\d+)?) seconds?$/.exec(body);
  if (seek && (player || body.includes('music')) && Number(seek[1]) <= 86400)
    return { player, command: { kind: 'seek', value: Number(seek[1]) } };
  const shuffle = /^(?:turn )?(?:music )?shuffle (on|off)$/.exec(body);
  if (shuffle && (player || body.includes('music')))
    return { player, command: { kind: 'shuffle', value: shuffle[1] === 'on' } };
  const repeat = /^(?:set )?(?:music )?repeat (?:to )?(off|all|one)$/.exec(body);
  if (repeat && (player || body.includes('music')))
    return { player, command: { kind: 'repeat', value: repeat[1] as 'off' | 'all' | 'one' } };
  const link = /^play\s+(.+)$/i.exec(app ? text.slice(0, app.index) : text);
  const ref = link && parseSpotifyLink(link[1]!);
  if (ref && player !== 'Music' && ['track', 'album', 'playlist'].includes(ref.kind))
    return { player: 'Spotify', command: { kind: 'playUri', uri: `spotify:${ref.kind}:${ref.id}` } };
  return null;
}

export async function runMusicRequest(
  raw: string,
  bridge: NativeMusicBridge | undefined,
): Promise<{ ok: boolean; message: string } | null> {
  const intent = parseMusicIntent(raw);
  if (!intent) return null;
  if (!bridge) return { ok: false, message: 'Native music is available in the Jargonaut Mac app.' };
  try {
    const setup = await bridge.setup();
    if (!setup.supported) return { ok: false, message: 'Native music needs macOS.' };
    const connected = setup.players.filter((p) => p.connected);
    const player = intent.player ?? (connected.find((p) => p.player === setup.preferred) ?? connected[0])?.player;
    if (!player || !connected.some((p) => p.player === player))
      return {
        ok: false,
        message: `Connect ${player ? MUSIC_LABELS[player] : 'Apple Music or Spotify'} in Settings → Music first.`,
      };
    const result = intent.command ? await bridge.command(player, intent.command) : await bridge.status(player);
    if (!result.ok) return { ok: false, message: result.error };
    const p = result.playback;
    const playing = p.track ? `${p.track}${p.artist ? ` by ${p.artist}` : ''}` : 'No track selected';
    return {
      ok: true,
      message: `${MUSIC_LABELS[player]}: ${p.state === 'playing' ? 'playing' : p.state === 'paused' ? 'paused' : 'stopped'}. ${playing}.`,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'The music player could not be reached.' };
  }
}
