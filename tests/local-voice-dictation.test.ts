import { describe, expect, it, vi } from 'vitest';
import { encodeWav16k, resampleTo16kPcm } from '../src/workspace-product/v4/audio-wav';
import { extractWav16kPcm } from '../electron/pilot-local-live';
import { transcribeVoiceAudio } from '../electron/islx-desktop-services';

function makeSineWav(durationSec = 0.25, sampleRate = 16_000, freq = 440): Uint8Array {
  const count = Math.round(durationSec * sampleRate);
  const pcm = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 12_000);
  }
  return encodeWav16k(pcm, sampleRate);
}

describe('free local voice dictation', () => {
  it('encodes and decodes 16 kHz mono WAV round-trip cleanly', () => {
    const samples = new Int16Array([0, 1200, -1200, 16384, -16384, 32767, -32768]);
    const wav = encodeWav16k(samples, 16_000);
    const decoded = extractWav16kPcm(wav);
    expect(decoded).not.toBeNull();
    expect(Array.from(decoded!)).toEqual(Array.from(samples));
  });

  it('resamples multi-channel 48 kHz float audio down to 16 kHz mono PCM16', () => {
    const left = new Float32Array(4800).fill(0.5);
    const right = new Float32Array(4800).fill(-0.5);
    const silentMix = resampleTo16kPcm([left, right], 48_000);
    expect(silentMix.length).toBe(1600);
    expect(Math.max(...Array.from(silentMix, (v) => Math.abs(v)))).toBeLessThanOrEqual(1);

    const mono48k = new Float32Array(4800).fill(0.25);
    const resampled = resampleTo16kPcm([mono48k], 48_000);
    expect(resampled.length).toBe(1600);
    expect(resampled[800]).toBeGreaterThan(7500);
    expect(resampled[800]).toBeLessThan(8600);
  });

  it('rejects non-WAV bytes in extractWav16kPcm', () => {
    expect(extractWav16kPcm(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]))).toBeNull();
  });

  it('transcribes locally for free with zero API keys even when Zero API spend is enabled', async () => {
    const wav = makeSineWav();
    const localTranscribe = vi.fn().mockResolvedValue({ text: 'Fix the failing test', engine: 'Whisper (local)' });
    const fetchFn = vi.fn();

    const res = await transcribeVoiceAudio({
      rawBytes: wav,
      rawMime: 'audio/wav',
      rawLang: 'en',
      rawEngine: 'auto',
      zeroApiSpend: true,
      readKey: () => null,
      localTranscribe,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    expect(res).toEqual({ ok: true, text: 'Fix the failing test', engine: 'Whisper (local)' });
    expect(localTranscribe).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('keeps local-only mode on-device without calling cloud endpoints even when keys exist', async () => {
    const wav = makeSineWav();
    const localTranscribe = vi.fn().mockResolvedValue({ text: 'Run build', engine: 'Moonshine (local)' });
    const fetchFn = vi.fn();

    const res = await transcribeVoiceAudio({
      rawBytes: wav,
      rawMime: 'audio/wav',
      rawLang: '',
      rawEngine: 'local',
      zeroApiSpend: false,
      readKey: () => 'sk-should-not-be-used',
      localTranscribe,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    expect(res).toEqual({ ok: true, text: 'Run build', engine: 'Moonshine (local)' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('falls back to free local Whisper when OpenAI is selected without an API key', async () => {
    const wav = makeSineWav();
    const localTranscribe = vi.fn().mockResolvedValue({ text: 'Open settings', engine: 'Whisper (local)' });

    const res = await transcribeVoiceAudio({
      rawBytes: wav,
      rawMime: 'audio/wav',
      rawLang: 'en',
      rawEngine: 'openai',
      zeroApiSpend: false,
      readKey: () => null,
      localTranscribe,
    });

    expect(res).toEqual({ ok: true, text: 'Open settings', engine: 'Whisper (local)' });
  });

  it('returns empty ok transcript for silent local recordings instead of asking for a paid API key', async () => {
    const wav = makeSineWav();
    const localTranscribe = vi.fn().mockResolvedValue({ text: '', engine: 'Whisper (local)' });

    const res = await transcribeVoiceAudio({
      rawBytes: wav,
      rawMime: 'audio/wav',
      rawLang: 'en',
      rawEngine: 'auto',
      zeroApiSpend: false,
      readKey: () => null,
      localTranscribe,
    });

    expect(res).toEqual({ ok: true, text: '', engine: 'Whisper (local)' });
  });
});
