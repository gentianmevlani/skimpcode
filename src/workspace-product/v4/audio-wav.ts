/**
 * Encodes a recorded browser audio Blob into 16 kHz mono 16-bit PCM WAV bytes so main-process
 * local speech engines (whisper.cpp / Moonshine ONNX) and cloud engines alike can transcribe it
 * without needing ffmpeg. Falls back to the original blob bytes if WebAudio is unavailable.
 */

const TARGET_RATE = 16_000;

export function encodeWav16k(pcm16: Int16Array, sampleRate = TARGET_RATE): Uint8Array {
  const byteLength = pcm16.byteLength;
  const out = new Uint8Array(44 + byteLength);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) out[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + byteLength, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, byteLength, true);
  for (let i = 0; i < pcm16.length; i += 1) {
    view.setInt16(44 + i * 2, pcm16[i]!, true);
  }
  return out;
}

/** Whether anybody talks in a WAV made here. Out of silence a speech engine makes up a word, such as "you". */
export function hasSound(wav: Uint8Array): boolean {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength), WINDOW = TARGET_RATE / 10;
  for (let from = 44; from + WINDOW * 2 <= wav.byteLength; from += WINDOW * 2) {
    let sum = 0;
    for (let i = 0; i < WINDOW; i += 1) sum += view.getInt16(from + i * 2, true) ** 2;
    // ponytail: one fixed level, half a percent of full scale. A level per microphone if quiet talkers are missed.
    if (Math.sqrt(sum / WINDOW) > 164) return true;
  }
  return false;
}

export function resampleTo16kPcm(channels: readonly Float32Array[], sampleRate: number): Int16Array {
  const srcLen = channels[0]?.length ?? 0;
  if (srcLen === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) return new Int16Array(0);
  const mono = channels.length === 1 ? channels[0]! : new Float32Array(srcLen);
  if (channels.length > 1) {
    const scale = 1 / channels.length;
    for (let c = 0; c < channels.length; c += 1) {
      const ch = channels[c]!;
      for (let i = 0; i < srcLen; i += 1) mono[i] += ch[i]! * scale;
    }
  }
  const outLen = Math.max(1, Math.round((srcLen * TARGET_RATE) / sampleRate));
  const out = new Int16Array(outLen);
  const ratio = sampleRate / TARGET_RATE;
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const lo = Math.min(srcLen - 1, Math.floor(pos));
    const hi = Math.min(srcLen - 1, lo + 1);
    const frac = pos - lo;
    const sample = mono[lo]! * (1 - frac) + mono[hi]! * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

export async function blobToWav16k(blob: Blob): Promise<{ readonly bytes: Uint8Array; readonly mime: string }> {
  const fallbackMime = blob.type || 'audio/webm';
  const raw = await blob.arrayBuffer();
  const AudioCtx =
    typeof globalThis !== 'undefined'
      ? ((globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ??
        (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
  if (!AudioCtx || raw.byteLength === 0) {
    return { bytes: new Uint8Array(raw), mime: fallbackMime };
  }
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(raw.slice(0));
    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c += 1) {
      channels.push(decoded.getChannelData(c));
    }
    const pcm = resampleTo16kPcm(channels, decoded.sampleRate);
    if (pcm.length === 0) return { bytes: new Uint8Array(raw), mime: fallbackMime };
    return { bytes: encodeWav16k(pcm, TARGET_RATE), mime: 'audio/wav' };
  } catch {
    return { bytes: new Uint8Array(raw), mime: fallbackMime };
  } finally {
    void ctx.close().catch(() => {});
  }
}
