/** Captions: listens to the film's own sound with the app's speech-to-text, and writes what it hears where it is said. */
import { captionLayers, clipBegins, clipLen, speechParts, type CreativeEdit, type Layer } from '../../../shared/film-edit';
import { encodeWav16k, resampleTo16kPcm } from './audio-wav';
import { islxDesktop, mediaUrl } from './desktop';

const RATE = 16_000;
export async function writeCaptions(root: string, edit: CreativeEdit, uid: () => string, say: (progress: string) => void): Promise<Layer[]> {
  const begins = clipBegins(edit.clips);
  const off = (row: string) => Boolean(edit.rows?.[row]?.off);
  // Music that repeats has nobody talking in it.
  const from = [
    ...(off('film') ? [] : edit.clips.flatMap((c, i) => (c.kind === 'video' && !c.muted && c.volume !== 0 && !c.motion ? [{ path: c.path, start: c.start, end: c.end, at: begins[i]!, speed: c.speed ?? 1, last: begins[i]! + clipLen(c) }] : []))),
    ...edit.sounds.flatMap((s) => (s.loop || s.muted || off(`S${s.row}`) ? [] : [{ path: s.path, start: s.start, end: s.end, at: s.at, speed: 1, last: s.at + s.end - s.start }])),
  ];
  const parts: { readonly pcm: Int16Array; readonly at: number; readonly seconds: number }[] = [];
  const opened = new Map<string, Int16Array | null>();
  say('Listening…');
  for (const f of from) {
    if (!opened.has(f.path)) opened.set(f.path, await (async () => {
      const audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await (await fetch(mediaUrl(root, f.path))).arrayBuffer());
      return resampleTo16kPcm(Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c)), audio.sampleRate);
    })().catch(() => null)); // A video without sound cannot be opened as sound.
    const all = opened.get(f.path);
    if (!all) continue;
    const used = all.subarray(Math.round(f.start * RATE), Math.round(f.end * RATE));
    for (const p of speechParts(used)) {
      const at = f.at + p.from / f.speed;
      parts.push({ pcm: used.slice(Math.round(p.from * RATE), Math.round(p.to * RATE)), at, seconds: Math.min(f.last - at, (p.to - p.from) / f.speed) });
    }
  }
  if (!parts.length) throw new Error('Nobody talks in this film yet.');
  const heard: { at: number; seconds: number; text: string }[] = [];
  let why = '';
  for (const [i, p] of parts.entries()) {
    say(`Writing ${i + 1} of ${parts.length}…`);
    const got = await islxDesktop()!.voiceTranscribe(encodeWav16k(p.pcm), 'audio/wav');
    if (got.ok) heard.push({ at: p.at, seconds: p.seconds, text: got.text }); else why = got.reason;
  }
  const row = Math.max(0, ...edit.layers.filter((l) => !l.caption).map((l) => l.row + 1));
  const layers = captionLayers(heard.sort((a, b) => a.at - b.at), uid, row);
  if (!layers.length) throw new Error(why || 'No words were heard.');
  return layers;
}
