/**
 * Dictation over GPT-Live (gpt-live-1): the mic on every prompt box and chat composer.
 *
 * Same call shape as Studio's live voice (studio/live-voice-client.ts): the renderer owns the
 * WebRTC peer and the `oai-events` data channel, main posts the SDP offer with the key it never
 * hands over (bridge.zetaVoiceConnect). Dictation only listens: it takes the owner's words from
 * `session.input_transcript.delta` and never plays the model's voice. Nothing is sent anywhere
 * else; the text lands in the box for the owner to read and send.
 */
import { ELEVENLABS_TRANSCRIBE_PATH, type HubBridge } from '../../shared/hub-api';
import { encodePcmWav, REFLEX_MAX_AUDIO_SECONDS } from '../../../../packages/zeta-reflex/src/audio.js';
import { normalizeAcousticCompounds } from '../../../../packages/zeta-reflex/src/domain-dictionary.js';
import { microphoneConstraints } from './audio-input';

export type DictationState = 'idle' | 'connecting' | 'listening' | 'transcribing' | 'error';

/** What MicButton drives: GPT-Live when a key is set, otherwise Morf Reflex on this Mac. */
export interface Dictation {
  start(): Promise<void>;
  /** Finish the take: what was heard is delivered. */
  stop(): void;
  /** Abandon the take: audio and words are discarded, nothing is transcribed or delivered, and the state ends idle. */
  cancel(): void;
}

type Json = Record<string, unknown>;

export class VoiceDictation implements Dictation {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private generation = 0;
  private _state: DictationState = 'idle';
  private _error: string | null = null;

  constructor(
    private readonly bridge: Pick<HubBridge, 'zetaVoiceConnect'>,
    private readonly onText: (delta: string) => void,
    private readonly onState: (state: DictationState, error: string | null) => void,
  ) {}

  get state(): DictationState {
    return this._state;
  }

  async start(): Promise<void> {
    if (this.pc) return;
    const gen = ++this.generation;
    this.set('connecting', null);
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints({ echoCancellation: true, noiseSuppression: true, autoGainControl: true }) });
      if (gen !== this.generation) {
        for (const t of mic.getTracks()) t.stop();
        return;
      }
      this.mic = mic;
      const pc = new RTCPeerConnection();
      this.pc = pc;
      const track = mic.getAudioTracks()[0];
      if (!track) throw new Error('No microphone was found.');
      pc.addTrack(track, mic);
      // Dictation listens only: the model's audio track is received but never played.
      pc.addTransceiver('audio', { direction: 'recvonly' });
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onmessage = (message) => {
        if (this.dc !== dc) return;
        let event: Json | null = null;
        try {
          const parsed: unknown = JSON.parse(String(message.data));
          event = parsed && typeof parsed === 'object' ? (parsed as Json) : null;
        } catch {
          return;
        }
        if (!event) return;
        if (event.type === 'session.started') this.set('listening', null);
        else if (event.type === 'session.input_transcript.delta' && typeof event.delta === 'string') this.onText(event.delta);
        else if (event.type === 'session.closed') this.stop();
        else if (event.type === 'error') {
          const err = event.error && typeof event.error === 'object' ? (event.error as Json) : null;
          this.fail(typeof err?.message === 'string' ? err.message : 'The voice session reported an error.');
        }
      };
      pc.onconnectionstatechange = () => {
        if (this.pc === pc && pc.connectionState === 'failed') this.fail('The voice connection dropped.');
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answer = await this.bridge.zetaVoiceConnect(offer.sdp ?? '');
      if (gen !== this.generation) return;
      if (!answer.ok) throw new Error(answer.message);
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      // GPT-Live announces session.started; until it does, the connected peer is already listening.
      if (this._state === 'connecting') this.set('listening', null);
    } catch (err) {
      if (gen !== this.generation) return;
      const message = err instanceof Error ? (err.name === 'NotAllowedError' ? 'Microphone access was refused.' : err.message) : String(err);
      this.fail(message);
    }
  }

  stop(): void {
    this.generation += 1;
    if (this.dc?.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ type: 'session.close' }));
      } catch {
        /* closing anyway */
      }
    }
    this.teardown();
    if (this._state !== 'error') this.set('idle', null);
  }

  /** Hang up without waiting for the last words: the peer is closed, so no further delta can land. */
  cancel(): void {
    this.generation += 1;
    this.teardown();
    this.set('idle', null);
  }

  private fail(message: string): void {
    this.generation += 1;
    this.teardown();
    this.set('error', message);
  }

  private teardown(): void {
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.dc?.close();
    this.pc?.close();
    this.mic = null;
    this.dc = null;
    this.pc = null;
  }

  private set(state: DictationState, error: string | null): void {
    this._state = state;
    this._error = error;
    this.onState(state, error);
  }

  get error(): string | null {
    return this._error;
  }
}

/**
 * Dictation with no key and no network: press to record (up to 20 s), press again and Morf Reflex
 * transcribes it on this Mac with whisper.cpp (/api/studio/reflex/transcribe, engine native).
 * The words land in the box at once, as GPT-Live's would.
 */
export class LocalDictation implements Dictation {
  private capture: { context: AudioContext; stream: MediaStream; processor: ScriptProcessorNode; source: MediaStreamAudioSourceNode; mute: GainNode; chunks: Float32Array[]; samples: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private generation = 0;

  constructor(
    private readonly bridge: Pick<HubBridge, 'studioRequest'>,
    private readonly onText: (delta: string) => void,
    private readonly onState: (state: DictationState, error: string | null) => void,
    /** Where main transcribes the take: Morf Reflex on this Mac, or ElevenLabs with the owner's key (ELEVENLABS_TRANSCRIBE_PATH). */
    private readonly path: string = '/api/studio/reflex/transcribe',
  ) {}

  async start(): Promise<void> {
    if (this.capture) return;
    const gen = ++this.generation;
    this.onState('connecting', null);
    let stream: MediaStream | null = null;
    let context: AudioContext | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints({ channelCount: 1, echoCancellation: true, noiseSuppression: true }), video: false });
      if (gen !== this.generation) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      context = new AudioContext();
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const mute = context.createGain();
      mute.gain.value = 0;
      const active = { context, stream, source, processor, mute, chunks: [] as Float32Array[], samples: 0, timer: setTimeout(() => this.stop(), REFLEX_MAX_AUDIO_SECONDS * 1000) };
      this.capture = active;
      processor.onaudioprocess = (e) => {
        if (this.capture !== active) return;
        const room = Math.floor(active.context.sampleRate * REFLEX_MAX_AUDIO_SECONDS) - active.samples;
        if (room <= 0) return;
        const chunk = e.inputBuffer.getChannelData(0).slice(0, room);
        active.chunks.push(chunk);
        active.samples += chunk.length;
      };
      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
      await context.resume();
      if (gen === this.generation) this.onState('listening', null);
    } catch (err) {
      for (const t of stream?.getTracks() ?? []) t.stop();
      void context?.close();
      this.capture = null;
      if (gen === this.generation) this.onState('error', err instanceof Error && err.name === 'NotAllowedError' ? 'Microphone access was refused.' : 'The microphone is unavailable.');
    }
  }

  /** Stop recording and transcribe what was said; stopping before anything was recorded just stops. */
  stop(): void {
    const active = this.capture;
    this.release();
    if (!active) return;
    if (active.samples < active.context.sampleRate / 4) {
      this.onState('idle', null);
      return;
    }
    void this.transcribe(active, ++this.generation);
  }

  /** Drop the recording unheard: nothing is sent to the transcriber, and a transcription already running is ignored. */
  cancel(): void {
    this.generation += 1;
    this.release();
    this.onState('idle', null);
  }

  private release(): void {
    const active = this.capture;
    this.capture = null;
    if (!active) return;
    clearTimeout(active.timer);
    active.processor.onaudioprocess = null;
    active.processor.disconnect();
    active.source.disconnect();
    active.mute.disconnect();
    for (const t of active.stream.getTracks()) t.stop();
    void active.context.close();
  }

  private async transcribe(active: { context: AudioContext; chunks: Float32Array[]; samples: number }, gen: number): Promise<void> {
    this.onState('transcribing', null);
    try {
      const samples = new Float32Array(active.samples);
      let offset = 0;
      for (const chunk of active.chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      const wav = encodePcmWav(samples, active.context.sampleRate);
      let binary = '';
      for (const byte of wav) binary += String.fromCharCode(byte);
      const response = await this.bridge.studioRequest({ method: 'POST', path: this.path, engine: 'native', body: { wavBase64: btoa(binary) } });
      if (gen !== this.generation) return;
      const body = response.body as { ok?: boolean; text?: string; message?: string } | null;
      if (!response.ok || body?.ok !== true || !body.text) throw new Error(body?.message ?? 'Nothing was heard. Try again, or type.');
      // A trailing space, so the next dictation joins it as a new sentence.
      this.onText(`${body.text} `);
      this.onState('idle', null);
    } catch (err) {
      if (gen === this.generation) this.onState('error', err instanceof Error ? err.message : 'Transcription failed.');
    }
  }
}

/** 16 kHz mono 16-bit PCM, Deepgram's input, averaged down from the capture rate. */
export function toPcm16k(samples: Float32Array, rate: number): Int16Array {
  const count = Math.floor((samples.length * 16_000) / rate);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * rate) / 16_000);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor(((i + 1) * rate) / 16_000)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j] ?? 0;
    const v = Math.max(-1, Math.min(1, sum / (end - start)));
    out[i] = Math.round(v * (v < 0 ? 32768 : 32767));
  }
  return out;
}

type DeepgramBridge = Pick<HubBridge, 'voiceDictationStart' | 'voiceDictationAudio' | 'voiceDictationFinish' | 'onVoiceDictation'>;

/**
 * Dictation over Deepgram, through main (the key stays there): the mic streams 16 kHz PCM, final
 * words land in the box as each phrase settles. Stopping asks Deepgram for its last words first.
 */
export class DeepgramDictation implements Dictation {
  private capture: { context: AudioContext; stream: MediaStream; processor: ScriptProcessorNode; source: MediaStreamAudioSourceNode; mute: GainNode } | null = null;
  private id: number | null = null;
  private unsubscribe: (() => void) | null = null;
  private generation = 0;

  constructor(
    private readonly bridge: DeepgramBridge,
    private readonly onText: (delta: string) => void,
    private readonly onState: (state: DictationState, error: string | null) => void,
  ) {}

  async start(): Promise<void> {
    if (this.id !== null) return;
    const gen = ++this.generation;
    this.onState('connecting', null);
    const started = await this.bridge.voiceDictationStart().catch(() => ({ ok: false as const, message: 'Deepgram is unavailable.' }));
    if (gen !== this.generation) {
      // Cancelled while main was opening the socket: close it, nobody is listening.
      if (started.ok) this.bridge.voiceDictationFinish(started.id);
      return;
    }
    if (!started.ok) {
      this.onState('error', started.message);
      return;
    }
    const id = started.id;
    this.id = id;
    this.unsubscribe = this.bridge.onVoiceDictation((event) => {
      if (event.id !== id || this.id !== id) return;
      if (event.type === 'text' && event.final) this.onText(`${event.text} `);
      else if (event.type === 'error') this.fail(event.message);
      else if (event.type === 'closed') this.end();
    });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints({ channelCount: 1, echoCancellation: true, noiseSuppression: true }), video: false });
      if (gen !== this.generation) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      const context = new AudioContext();
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const mute = context.createGain();
      mute.gain.value = 0;
      processor.onaudioprocess = (e) => {
        if (this.id !== id) return;
        const pcm = toPcm16k(e.inputBuffer.getChannelData(0), context.sampleRate);
        this.bridge.voiceDictationAudio(id, pcm.buffer as ArrayBuffer);
      };
      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);
      this.capture = { context, stream, processor, source, mute };
      await context.resume();
      if (gen === this.generation) this.onState('listening', null);
    } catch (err) {
      if (gen !== this.generation) return;
      // The socket main opened is still listening: close it, or it stays open with nobody sending.
      this.bridge.voiceDictationFinish(id);
      this.fail(err instanceof Error && err.name === 'NotAllowedError' ? 'Microphone access was refused.' : 'The microphone is unavailable.');
    }
  }

  stop(): void {
    if (this.id === null) return;
    this.release();
    this.onState('transcribing', null);
    this.bridge.voiceDictationFinish(this.id);
    // Deepgram closes after its last words; if it does not, stop waiting.
    const id = this.id;
    setTimeout(() => {
      if (this.id === id) this.end();
    }, 3000);
  }

  /** Stop sending and stop listening for words: main is told to close the socket, and its last words are never delivered. */
  cancel(): void {
    this.generation += 1;
    const id = this.id;
    this.release();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.id = null;
    if (id !== null) this.bridge.voiceDictationFinish(id);
    this.onState('idle', null);
  }

  private release(): void {
    const c = this.capture;
    this.capture = null;
    if (!c) return;
    c.processor.onaudioprocess = null;
    c.processor.disconnect();
    c.source.disconnect();
    c.mute.disconnect();
    for (const t of c.stream.getTracks()) t.stop();
    void c.context.close();
  }

  private end(): void {
    this.release();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.id = null;
    this.onState('idle', null);
  }

  private fail(message: string): void {
    this.generation += 1;
    this.end();
    this.onState('error', message);
  }
}

/**
 * GPT-Live first, then Deepgram, then ElevenLabs, then Morf Reflex on this Mac: an engine that cannot start
 * (no key, refused, offline) hands the press to the next, so the mic always does something.
 */
export class ChainDictation implements Dictation {
  private active: Dictation | null = null;
  private stopped = false;
  private cancelled = false;

  constructor(
    private readonly engines: ((onState: (state: DictationState, error: string | null) => void) => Dictation)[],
    private readonly onState: (state: DictationState, error: string | null) => void,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    this.cancelled = false;
    await this.tryFrom(0);
  }

  private async tryFrom(index: number): Promise<void> {
    if (this.cancelled) return;
    const make = this.engines[index];
    if (!make) {
      this.onState('error', 'No voice engine could start.');
      return;
    }
    let reached = false;
    let moved = false;
    const engine = make((state, error) => {
      if (this.active !== engine) return;
      if (state === 'listening') reached = true;
      // Failed before it ever listened: the next engine takes the press.
      if (state === 'error' && !reached && index + 1 < this.engines.length) {
        if (!moved) {
          moved = true;
          void this.tryFrom(index + 1);
        }
        return;
      }
      this.onState(state, error);
    });
    this.active = engine;
    await engine.start();
    if (this.stopped && this.active === engine) engine.stop();
  }

  stop(): void {
    this.stopped = true;
    this.active?.stop();
  }

  /** The active engine drops its take; a press that was still handing over to the next engine goes no further. */
  cancel(): void {
    this.cancelled = true;
    this.active?.cancel();
    this.active = null;
  }
}

/** The mic's engines in order for this Mac: whatever is set up, then local. */
export async function createDictation(
  bridge: Pick<HubBridge, 'voiceListeners' | 'zetaVoiceConnect' | 'studioRequest'> & DeepgramBridge,
  onText: (delta: string) => void,
  onState: (state: DictationState, error: string | null) => void,
): Promise<Dictation> {
  const listeners: { gptLive: boolean; deepgram: boolean; elevenlabs?: boolean } = await bridge.voiceListeners().catch(() => ({ gptLive: false, deepgram: false }));
  const deliver = (text: string) => onText(normalizeAcousticCompounds(text));
  const engines: ((s: (state: DictationState, error: string | null) => void) => Dictation)[] = [];
  // The take Morf Reflex would read, transcribed by ElevenLabs with the key Morf's ElevenLabs voice already uses.
  if (listeners.elevenlabs) engines.push((s) => new LocalDictation(bridge, deliver, s, ELEVENLABS_TRANSCRIBE_PATH));
  if (listeners.deepgram) engines.push((s) => new DeepgramDictation(bridge, deliver, s));
  engines.push((s) => new LocalDictation(bridge, deliver, s));
  return new ChainDictation(engines, onState);
}
