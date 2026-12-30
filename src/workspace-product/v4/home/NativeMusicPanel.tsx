import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { Music2, Pause, Play, Repeat, Shuffle, SkipBack, SkipForward, Volume1, Volume2 } from 'lucide-react';

import {
  MUSIC_LABELS,
  MUSIC_PLAYERS,
  type MusicCommand,
  type MusicPlayback,
  type MusicPlayer,
  type MusicResult,
  type MusicSetup,
} from '../../../../shared/native-music';
import { parseSpotifyLink } from '../../../workspace/morf/apps/desktop/src/lib/spotify';
import { musicCommand, musicNow } from './widget-shims';
import './native-music.css';

const CHANGED = 'wholestack:music-changed';
const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const percent = (at: number, of: number) => (of > 0 ? Math.min(100, Math.max(0, (at / of) * 100)) : 0);
/** A cover with no artwork still reads as this record: two hues from its title and artist, the same every time. */
function hues(seed: string): [number, number] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return [h % 360, (h >>> 9) % 360];
}
/** Main sends the cover as a data: image; nothing else is drawn. */
const cover = (p: MusicPlayback): string | null => (p.artwork?.startsWith('data:image/') ? p.artwork : null);
const coverStyle = (p: MusicPlayback): CSSProperties | undefined => {
  if (cover(p)) return undefined;
  const [a, b] = hues(`${p.track ?? ''}·${p.artist ?? ''}·${p.player}`);
  return { ['--nm-a' as string]: `${a}`, ['--nm-b' as string]: `${b}` };
};
/** The cover, blurred large behind the player, as the Now Playing widget tints itself from the record. */
function Artwork({ playback }: { playback: MusicPlayback }) {
  const art = cover(playback);
  const style = art ? { backgroundImage: `url("${art}")` } : coverStyle(playback);
  return <div className="nm__glow" aria-hidden="true" data-art={art ? '' : undefined} style={style} />;
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Music could not be reached. Try again.');

/** The same player and setup in Settings and Home; no native reads before a player is connected. */
export function NativeMusicPanel({ setupOnly: setupProp = false }: { setupOnly?: boolean }) {
  // Setup on the card opens the connect list in place (SkimpCode has no Settings › Music page to send it to).
  const [showSetup, setShowSetup] = useState(false);
  const setupOnly = setupProp || showSetup;
  const bridge = typeof window !== 'undefined' ? window.wholestackNativeMac?.music : undefined;
  const [setup, setSetup] = useState<MusicSetup | null>(null);
  const [selected, setSelected] = useState<MusicPlayer | null>(null);
  const [result, setResult] = useState<MusicResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<MusicPlayer | null>(null);
  const [link, setLink] = useState('');
  const [seek, setSeek] = useState<number | null>(null);
  const mounted = useRef(true);
  const id = useId();
  const player = selected ?? setup?.preferred ?? 'Music';
  const connected = setup?.players.find((p) => p.player === player)?.connected === true;

  useEffect(() => {
    mounted.current = true;
    if (!bridge)
      return () => {
        mounted.current = false;
      };
    let generation = 0;
    const refresh = () => {
      const mine = ++generation;
      void bridge.setup().then(
        (next) => {
          if (mounted.current && mine === generation) {
            setSetup(next);
            setError(null);
          }
        },
        (e) => {
          if (mounted.current && mine === generation) setError(errorText(e));
        },
      );
    };
    refresh();
    window.addEventListener(CHANGED, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      mounted.current = false;
      generation++;
      window.removeEventListener(CHANGED, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge || !connected || busy || setupOnly) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    const refresh = async () => {
      if (!active || reading || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      try {
        const next = await bridge.status(player);
        if (active) setResult(next);
      } catch (e) {
        if (active) setError(errorText(e));
      } finally {
        reading = false;
        if (active) timer = setTimeout(refresh, 3000);
      }
    };
    const visibility = () => {
      if (document.hidden) clearTimeout(timer);
      else void refresh();
    };
    void refresh();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [bridge, player, connected, busy, setupOnly]);

  // What Morf did to the player shows here at once, not at the next read.
  useEffect(() => musicNow.subscribe(() => {
    const next = musicNow.get().result;
    if (mounted.current && next?.ok && next.playback.player === player) setResult(next);
  }), [player]);

  const act = async (target: MusicPlayer, run: () => Promise<MusicResult | void>, setupChanged = false) => {
    setBusy(target);
    setError(null);
    try {
      const next = await run();
      if (!mounted.current) return;
      if (next) {
        setResult(next);
        if (!next.ok) setError(next.error);
      } else setResult(null);
      if (setupChanged) {
        const nextSetup = await bridge!.setup();
        if (!mounted.current) return;
        setSetup(nextSetup);
        window.dispatchEvent(new Event(CHANGED));
      }
    } catch (e) {
      if (mounted.current) setError(errorText(e));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };
  // The same command Morf sends (widget-runtime/music.ts): one way to the player, whoever asked.
  const command = (c: MusicCommand) => bridge && void act(player, () => musicCommand(player, c));
  const getSpotify = () =>
    void act('Spotify', async () => {
      window.open('https://www.spotify.com/download/mac/', '_blank', 'noopener');
    });
  const playback = result?.ok && result.playback.player === player ? result.playback : null;
  const missing = setup ? setup.players.find((p) => p.player === player)?.installed === false : false;
  const failure = result && !result.ok ? result : null;

  if (!bridge)
    return (
      <div className="nm nm--empty">
        <Music2 aria-hidden="true" />
        <strong>Music on your Mac</strong>
        <p>Open SkimpCode on macOS to connect Apple Music or Spotify.</p>
      </div>
    );
  if (!setup)
    return (
      <div className="nm" role="status">
        {error ?? 'Checking music apps…'}
        {error ? (
          <button type="button" className="btn btn--sm" onClick={() => window.dispatchEvent(new Event(CHANGED))}>
            Try again
          </button>
        ) : null}
      </div>
    );
  if (!setup.supported)
    return (
      <div className="nm nm--empty">
        <Music2 aria-hidden="true" />
        <strong>Music on your Mac</strong>
        <p>Native Apple Music and Spotify controls need macOS.</p>
      </div>
    );

  return (
    <section className={`nm${setupOnly ? ' nm--setup' : ' nm--player'}`} aria-label="Music on your Mac">
      {setupOnly ? (
        <div className="nm__connections">
          {showSetup ? (
            <button type="button" className="nm__text-button nm__setup-done" onClick={() => setShowSetup(false)}>
              Done
            </button>
          ) : null}
          {setup.players.map((p) => (
            <div key={p.player} className="nm__connection" data-player={p.player}>
              <Music2 size={22} aria-hidden="true" />
              <div className="nm__connection-copy">
                <strong>{MUSIC_LABELS[p.player]}</strong>
                <span>
                  {p.connected
                    ? 'Connected on this Mac'
                    : p.installed
                      ? 'Uses the account in your desktop app'
                      : 'Install the desktop app to connect'}
                </span>
              </div>
              <button
                type="button"
                className={`btn btn--sm${p.connected ? '' : ' btn--primary'}`}
                disabled={busy !== null || (p.player === 'Music' && !p.installed && !p.connected)}
                onClick={() => {
                  setSelected(p.player);
                  if (!p.installed && !p.connected && p.player === 'Spotify') {
                    getSpotify();
                    return;
                  }
                  void act(
                    p.player,
                    () => (p.connected ? bridge.disconnect(p.player) : bridge.connect(p.player)),
                    true,
                  );
                }}
              >
                {busy === p.player
                  ? 'Working…'
                  : p.connected
                    ? 'Disconnect'
                    : !p.installed && p.player === 'Spotify'
                      ? 'Get Spotify'
                      : `Connect ${MUSIC_LABELS[p.player]}`}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <>
          <header className="nm__header">
            <div className="nm__tabs" role="group" aria-label="Music app">
              {MUSIC_PLAYERS.map((p) => (
                <button
                  type="button"
                  key={p}
                  aria-pressed={p === player}
                  disabled={busy !== null}
                  onClick={() => {
                    setSelected(p);
                    setResult(null);
                    setError(null);
                    setSeek(null);
                    setLink('');
                  }}
                >
                  {MUSIC_LABELS[p]}
                </button>
              ))}
            </div>
            <button type="button" className="nm__text-button" onClick={() => setShowSetup(true)}>
              Setup
            </button>
          </header>
          {!connected ? (
            <div className="nm__empty-player">
              <Music2 size={30} aria-hidden="true" />
              <strong>Bring your music here</strong>
              <p>
                {missing
                  ? `${MUSIC_LABELS[player]} is not installed on this Mac. Install the desktop app, then connect it here.`
                  : `Connect ${MUSIC_LABELS[player]} to see what’s playing and control it from SkimpCode.`}
              </p>
              <button
                type="button"
                className="btn btn--sm btn--primary"
                disabled={busy !== null || (missing && player === 'Music')}
                onClick={() => (missing && player === 'Spotify' ? getSpotify() : void act(player, () => bridge.connect(player), true))}
              >
                {busy ? 'Connecting…' : missing && player === 'Spotify' ? 'Get Spotify' : `Connect ${MUSIC_LABELS[player]}`}
              </button>
              {error ? <p className="nm__error" role="alert">{error}</p> : null}
            </div>
          ) : playback ? (
            <>
              <Artwork playback={playback} />
              <div className="nm__now" data-state={playback.state}>
                <div className="nm__cover" aria-hidden="true" style={coverStyle(playback)}>
                  {cover(playback) ? <img src={cover(playback)!} alt="" draggable={false} /> : <Music2 size={26} strokeWidth={1.6} />}
                </div>
                <div className="nm__meta">
                  <div className="nm__title" title={playback.track ?? undefined}>{playback.track ?? 'Ready to play'}</div>
                  <div className="nm__artist">{playback.artist ?? `Choose something in ${MUSIC_LABELS[player]}`}</div>
                  {playback.album ? <div className="nm__album">{playback.album}</div> : null}
                </div>
                {playback.state === 'playing' ? (
                  <span className="nm__bars" aria-hidden="true"><i /><i /><i /></span>
                ) : null}
              </div>
              <label className="nm__progress" htmlFor={`${id}-seek`}>
                <span className="sr-only">Playback position</span>
                <input
                  id={`${id}-seek`}
                  aria-label="Playback position"
                  type="range"
                  min="0"
                  max={playback.duration || 1}
                  step="1"
                  value={seek ?? playback.position}
                  style={{ ['--p' as string]: `${percent(seek ?? playback.position, playback.duration)}%` }}
                  disabled={busy !== null || playback.duration <= 0}
                  onChange={(e) => setSeek(Number(e.target.value))}
                  onPointerUp={(e) => {
                    command({ kind: 'seek', value: Number(e.currentTarget.value) });
                    setSeek(null);
                  }}
                  onKeyUp={(e) => {
                    if (
                      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(
                        e.key,
                      )
                    ) {
                      command({ kind: 'seek', value: Number(e.currentTarget.value) });
                      setSeek(null);
                    }
                  }}
                />
                <div className="nm__time">
                  <div>{time(seek ?? playback.position)}</div>
                  <div>-{time(Math.max(0, playback.duration - (seek ?? playback.position)))}</div>
                </div>
              </label>
              <div className="nm__transport">
                <button
                  type="button"
                  aria-label="Shuffle"
                  aria-pressed={playback.shuffle}
                  disabled={busy !== null}
                  onClick={() => command({ kind: 'shuffle', value: !playback.shuffle })}
                >
                  <Shuffle size={15} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  aria-label="Previous track"
                  disabled={busy !== null}
                  onClick={() => command({ kind: 'previous' })}
                >
                  <SkipBack size={22} fill="currentColor" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  className="nm__play"
                  aria-label={playback.state === 'playing' ? 'Pause music' : 'Play music'}
                  disabled={busy !== null}
                  onClick={() => command({ kind: playback.state === 'playing' ? 'pause' : 'play' })}
                >
                  {playback.state === 'playing' ? <Pause size={20} fill="currentColor" strokeWidth={0} /> : <Play size={20} fill="currentColor" strokeWidth={0} className="nm__play-glyph" />}
                </button>
                <button
                  type="button"
                  aria-label="Next track"
                  disabled={busy !== null}
                  onClick={() => command({ kind: 'next' })}
                >
                  <SkipForward size={22} fill="currentColor" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  aria-label={`Repeat: ${playback.repeat}`}
                  aria-pressed={playback.repeat !== 'off'}
                  disabled={busy !== null}
                  onClick={() =>
                    command({
                      kind: 'repeat',
                      value:
                        playback.repeat === 'off'
                          ? 'all'
                          : playback.repeat === 'all' && player === 'Music'
                            ? 'one'
                            : 'off',
                    })
                  }
                >
                  <Repeat size={15} strokeWidth={2} />
                  {playback.repeat === 'one' ? <small>1</small> : null}
                </button>
              </div>
              <label className="nm__volume">
                <Volume1 size={14} aria-hidden="true" />
                <span className="sr-only">Player volume</span>
                <input
                  type="range"
                  aria-label="Player volume"
                  min="0"
                  max="100"
                  step="1"
                  defaultValue={playback.volume}
                  key={`${player}-${playback.volume}`}
                  disabled={busy !== null}
                  onPointerUp={(e) => command({ kind: 'volume', value: Number(e.currentTarget.value) })}
                  onKeyUp={(e) => {
                    if (
                      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(
                        e.key,
                      )
                    )
                      command({ kind: 'volume', value: Number(e.currentTarget.value) });
                  }}
                  onInput={(e) => e.currentTarget.style.setProperty('--p', `${e.currentTarget.value}%`)}
                  style={{ ['--p' as string]: `${playback.volume}%` }}
                />
                <Volume2 size={14} aria-hidden="true" />
              </label>
              {player === 'Spotify' ? (
                <form
                  className="nm__link"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const ref = parseSpotifyLink(link);
                    if (!ref || !['track', 'album', 'playlist'].includes(ref.kind)) {
                      setError('Paste a Spotify track, album, or playlist link.');
                      return;
                    }
                    command({ kind: 'playUri', uri: `spotify:${ref.kind}:${ref.id}` });
                  }}
                >
                  <input
                    aria-label="Spotify link"
                    placeholder="Paste a Spotify track or playlist link"
                    value={link}
                    onChange={(e) => setLink(e.target.value)}
                  />
                  <button type="submit" className="btn btn--sm" disabled={busy !== null || !link.trim()}>
                    Play
                  </button>
                </form>
              ) : null}
            </>
          ) : !failure ? (
            <p role="status">Reading {MUSIC_LABELS[player]}…</p>
          ) : null}
        </>
      )}
      {error || failure ? (
        <div className="nm__error" role="alert">
          <p>{error ?? failure?.error}</p>
          {failure?.code === 'PERMISSION' ? (
            <button type="button" className="btn btn--sm" onClick={() => void act(player, () => bridge.openSettings())}>
              Open Automation settings
            </button>
          ) : null}
          {connected && !setupOnly ? (
            <button
              type="button"
              className="btn btn--sm"
              disabled={busy !== null}
              onClick={() => void act(player, () => bridge.connect(player), true)}
            >
              Reconnect
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
