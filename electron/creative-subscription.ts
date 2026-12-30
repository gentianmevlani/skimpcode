/**
 * Create without paid generator keys: the user's own subscriptions and local rendering.
 *
 *  - Images and logos: Codex's built-in image generation, run headless on the user's ChatGPT plan.
 *  - Text (documents, Studio Drop plans, song scores): Codex on the same plan.
 *  - Songs: Codex writes a short score; SkimpCode plays it on simple synths here and writes a WAV.
 *  - Video: SkimpCode animates stills (camera push-ins, crossfades, a closing title) in a hidden window and records a WebM.
 *
 * Codex runs with the same lean flags as a Work turn (no user MCP servers, plugins or skills), in a scratch
 * folder inside the project, with a workspace-write sandbox and no approval prompts.
 */
import { BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import type { Score } from './creative-synth';
import { spawnTree, stopTree } from '../shared/process-tree.mjs';

const CODEX_TIMEOUT = 10 * 60_000;

/** Global npm bins under Node version managers (fnm, nvm), newest Node first, plus npm's and bun's own global folders. */
export function versionManagerBins(home = os.homedir()): string[] {
  const versions = (dir: string, bin: string) => {
    try {
      return readdirSync(dir).filter((v) => /^v\d/.test(v))
        .sort((a, b) => b.slice(1).localeCompare(a.slice(1), undefined, { numeric: true }))
        .map((v) => join(dir, v, bin));
    } catch { return []; }
  };
  return [
    join(home, '.local/share/fnm/aliases/default/bin'),
    ...versions(join(home, '.local/share/fnm/node-versions'), 'installation/bin'),
    ...versions(join(home, 'Library/Application Support/fnm/node-versions'), 'installation/bin'),
    ...versions(join(home, '.nvm/versions/node'), 'bin'),
    join(home, '.volta/bin'), join(home, '.npm-global/bin'), join(home, '.bun/bin'),
  ];
}

/** An agent CLI by name: the override, the usual install folders, then npm globals under Node version managers. */
export function findCli(name: string, override?: string): string | null {
  return [override || '', join(os.homedir(), '.local/bin', name), '/opt/homebrew/bin/' + name, '/usr/local/bin/' + name,
    ...versionManagerBins().map((dir) => join(dir, name))]
    .find(path => path && existsSync(path)) ?? null;
}

export function codexBinary(): string | null {
  return [
    process.env.ISLX_CODEX_BIN || '',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ].find((p) => p && existsSync(p)) ?? findCli('codex');
}

/** One headless Codex turn in `dir`; returns its last message. */
/** `network`: let the turn's shell reach the internet (the workspace-write sandbox blocks it by default). */
/** `images`: attached to the prompt. `readOnly`: the turn may read but not write (a juror). `outputSchema`: a JSON Schema file the answer must match. */
export interface CodexRunOptions { readonly network?: boolean; readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv; readonly images?: readonly string[]; readonly readOnly?: boolean; readonly ephemeral?: boolean; readonly outputSchema?: string }
/**
 * Codex describes its own read-only sandbox to the model, which then refuses to save files that the app, not Codex, would
 * write. This drops the description only; the sandbox stays.
 */
export const CODEX_NO_SANDBOX_NOTE = ['-c', 'include_permissions_instructions=false'] as const;

export function codexRun(dir: string, prompt: string, cancel: AbortSignal, effort: 'low' | 'medium' | 'high' = 'low', opts: CodexRunOptions = {}): Promise<string> {
  const bin = codexBinary();
  if (!bin) return Promise.reject(new Error('Add a generator key, or install Codex (ChatGPT app) to create on your ChatGPT plan.'));
  mkdirSync(dir, { recursive: true });
  const workDir = realpathSync(dir);
  const last = join(workDir, '.last-message.txt');
  return new Promise((done, fail) => {
    if (cancel.aborted) { fail(new Error('Cancelled.')); return; }
    const child = spawnTree(bin, [
      'exec', '--skip-git-repo-check', ...(opts.ephemeral ? ['--ephemeral'] : []), '-C', workDir, '-s', opts.readOnly ? 'read-only' : 'workspace-write',
      '--ignore-user-config', '--disable', 'plugins', '--disable', 'apps', '--disable', 'multi_agent', '--disable', 'multi_agent_v2',
      '-c', 'skills.include_instructions=false', '-c', 'approval_policy="never"', '-c', `model_reasoning_effort="${effort}"`,
      ...(opts.readOnly ? CODEX_NO_SANDBOX_NOTE : []),
      ...(opts.network ? ['-c', 'sandbox_workspace_write.network_access=true'] : []),
      ...(opts.images ?? []).flatMap((img) => ['-i', realpathSync(img)]),
      ...(opts.outputSchema ? ['--output-schema', realpathSync(opts.outputSchema)] : []),
      '-o', last, '--', prompt,
    ], { cwd: workDir, stdio: ['ignore', 'pipe', 'pipe'], ...(opts.env ? { env: opts.env } : {}) });
    let tail = '';
    const keep = (b: Buffer) => { tail = (tail + b.toString()).slice(-2000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const stop = () => void stopTree(child);
    const timer = setTimeout(stop, opts.timeoutMs ?? CODEX_TIMEOUT);
    cancel.addEventListener('abort', stop, { once: true });
    child.on('error', (err) => { clearTimeout(timer); fail(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      cancel.removeEventListener('abort', stop);
      if (cancel.aborted) { fail(new Error('Cancelled.')); return; }
      const text = existsSync(last) ? readFileSync(last, 'utf8').trim() : '';
      if (code === 0 && text) { done(text); return; }
      // Codex repeats the prompt on stderr, so only its own error lines say what went wrong.
      const lines = tail.split('\n').filter(Boolean);
      const errors = lines.filter((line) => /^ERROR\b|^not logged in/i.test(line)).join('\n');
      const why = /usage limit|rate limit/i.test(errors) ? 'Your ChatGPT plan hit its usage limit; try again later.' : /not logged in|login|sign in|unauthorized/i.test(errors) ? 'Sign in to Codex (ChatGPT) first.' : lines.slice(-2).join(' ').slice(0, 280);
      fail(new Error(`Codex: ${why || `exited with code ${code}`}`));
    });
  });
}

const pictureIn = (url: string): { readonly media_type: string; readonly data: string } => {
  const [head = '', data = ''] = url.split(',', 2);
  return { media_type: /^data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg', data };
};

export function claudeBinary(): string | null {
  return findCli('claude', process.env.ISLX_CLAUDE_BIN);
}

/** One headless Claude Code turn with no tools (text in, text out) on the user's Claude plan. `images`: data URLs it sees before the words. */
export function claudeRun(dir: string, prompt: string, cancel: AbortSignal, model?: string, images: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const bin = claudeBinary();
  if (!bin) return Promise.reject(new Error('Claude Code is not installed.'));
  mkdirSync(dir, { recursive: true });
  return new Promise((done, fail) => {
    if (cancel.aborted) { fail(new Error('Cancelled.')); return; }
    const child = spawnTree(bin, ['-p', ...(images.length ? ['--input-format', 'stream-json', '--verbose'] : [prompt]), ...(model ? ['--model', model] : []), '--output-format', images.length ? 'stream-json' : 'text', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local'], { cwd: dir, env, stdio: [images.length ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (child.stdin) {
      child.stdin.on('error', () => { /* it exited at once; `close` says why */ });
      child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [
        ...images.map((url) => ({ type: 'image', source: { type: 'base64', ...pictureIn(url) } })), { type: 'text', text: prompt },
      ] } })}\n`);
    }
    let out = ''; let err = '';
    child.stdout?.on('data', (b: Buffer) => { out += b.toString(); });
    child.stderr?.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-2000); });
    const stop = () => void stopTree(child);
    const timer = setTimeout(stop, CODEX_TIMEOUT);
    cancel.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => { clearTimeout(timer); fail(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      cancel.removeEventListener('abort', stop);
      if (cancel.aborted) { fail(new Error('Cancelled.')); return; }
      if (images.length) {
        const line = out.split('\n').find((l) => l.includes('"type":"result"'));
        const answer = line ? JSON.parse(line) as { result?: string; is_error?: boolean } : null;
        out = answer?.result ?? '';
        if (answer?.is_error) { fail(new Error(`Claude: ${out.slice(0, 280)}`)); return; }
      }
      // A plan limit is reported on stdout with exit 0.
      if (code === 0 && out.trim() && !/hit your .*limit|usage limit/i.test(out.slice(0, 300))) { done(out.trim()); return; }
      fail(new Error(`Claude: ${(out.trim() || err).split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 280) || `exited with code ${code}`}`));
    });
  });
}

/**
 * One question to whichever agent is signed in (Claude Code, then Codex), text in and text out, with no tools and no
 * project in reach. An answer `accept` cannot read is asked of the next agent. `images`: data URLs, in the order the prompt names them.
 */
export async function askSignedInAgent<T>(prompt: string, accept: (text: string) => T | null | undefined, timeoutMs = 120_000, images: readonly string[] = []): Promise<T> {
  const lanes = [
    ...(claudeBinary() ? [(dir: string) => claudeRun(dir, prompt, AbortSignal.timeout(timeoutMs), undefined, images)] : []),
    ...(codexBinary() ? [(dir: string) => codexRun(dir, prompt, AbortSignal.timeout(timeoutMs), 'medium', { readOnly: true, timeoutMs, images: images.map((url, i) => {
      const { media_type, data } = pictureIn(url), file = join(dir, `picture-${i + 1}.${media_type === 'image/png' ? 'png' : 'jpg'}`);
      writeFileSync(file, Buffer.from(data, 'base64'), { mode: 0o600 });
      return file;
    }) })] : []),
  ];
  if (!lanes.length) throw new Error('Sign in to Claude Code or Codex first.');
  const scratch = mkdtempSync(join(os.tmpdir(), 'skimpcode-ask-'));
  try {
    for (const lane of lanes) {
      try { const found = accept(await lane(scratch)); if (found) return found; } catch { /* next lane */ }
    }
    throw new Error('Your agents did not answer. Try again in a minute.');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Codex image generation; returns the PNG path inside `dir`. `source`: a file in `dir` to edit. */
export async function codexImage(dir: string, prompt: string, aspect: string, cancel: AbortSignal, source?: string): Promise<string> {
  const out = join(dir, 'out.png');
  rmSync(out, { force: true });
  const shape = aspect === '1:1' ? 'square' : `aspect ratio ${aspect}`;
  await codexRun(dir, [
    source
      ? `Edit the image ./${source} with your built-in image generation tool, using it as the reference image. Make exactly one image, ${shape}.`
      : `Generate exactly one image with your built-in image generation tool, ${shape}.`,
    '', prompt, '',
    'Then copy the generated PNG to ./out.png in the current directory. Do not write any code or other files. Reply with only OK.',
  ].join('\n'), cancel);
  if (!existsSync(out)) throw new Error('Codex did not save an image.');
  return out;
}

/* ---------------- Songs: a score from Codex, played on simple synths (creative-synth.ts) ---------------- */

export async function codexScore(dir: string, prompt: string, seconds: number, cancel: AbortSignal): Promise<Score> {
  const text = await codexRun(dir, `Compose a short instrumental piece for this brief: ${prompt}
It will be played on simple synths (soft pad, bass, a bell-like lead, light drums) and must last about ${seconds} seconds.
Reply with only JSON: {"bpm": number 60-140, "chords": [[MIDI notes]] one chord per bar (3-4 notes, 48-72), "melody": [{"t": start beat, "d": length in beats, "n": MIDI note 60-84}], "drums": boolean}.
Write enough bars to fill the length, a memorable hook that repeats once, and end on the tonic.`, cancel);
  const j = JSON.parse((/```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text).trim()) as Partial<Score>;
  const bpm = Math.min(160, Math.max(50, Number(j.bpm) || 90));
  const chords = Array.isArray(j.chords) ? j.chords.filter(Array.isArray).map((c) => c.map(Number).filter((n) => n > 20 && n < 110)).filter((c) => c.length) : [];
  const melody = Array.isArray(j.melody) ? j.melody.map((m) => ({ t: Number(m?.t), d: Number(m?.d), n: Number(m?.n) })).filter((m) => m.t >= 0 && m.d > 0 && m.n > 20 && m.n < 110) : [];
  if (!chords.length && !melody.length) throw new Error('Codex did not write a score.');
  return { bpm, chords, melody, drums: j.drums !== false };
}

/* ---------------- Video: stills animated and recorded in a hidden window ---------------- */

export interface MotionSpec {
  /** Absolute paths of the stills, in order. */
  readonly images: readonly string[];
  readonly logo?: string;
  readonly audio?: string;
  readonly title?: string;
  readonly brand?: string;
  /** [ink, paper, accent] */
  readonly palette?: readonly string[];
  /** A storyboard shot's camera move. */
  readonly camera?: string;
  readonly seconds: number;
  readonly aspect: string;
}

const dataUrl = (file: string, mime: string) => `data:${mime};base64,${readFileSync(file).toString('base64')}`;
const mimeOf = (file: string) => (/\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : /\.wav$/i.test(file) ? 'audio/wav' : /\.mp3$/i.test(file) ? 'audio/mpeg' : 'image/jpeg');

export function motionMimeCandidates(hasAudio: boolean): readonly string[] {
  return hasAudio
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
}

function ffmpegBinary(): string | null {
  return [process.env.ISLX_FFMPEG_BIN || '', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']
    .find((p) => p && existsSync(p)) ?? null;
}

/**
 * Chromium's canvas MediaRecorder tags WebM output with alpha_mode=1 (forcing software libvpx decode
 * threads per video element) and leaves duration/cues unset. Lossless remux strips alpha_mode and
 * writes real duration + seek cues when ffmpeg is present.
 */
export async function remuxMotionWebm(webm: Buffer, cancel?: AbortSignal): Promise<Buffer> {
  const bin = ffmpegBinary();
  if (!bin || webm.length === 0 || cancel?.aborted) return webm;
  const dir = mkdtempSync(join(os.tmpdir(), 'islx-motion-'));
  const input = join(dir, 'in.webm');
  const output = join(dir, 'out.webm');
  try {
    writeFileSync(input, webm);
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        bin,
        ['-y', '-loglevel', 'error', '-i', input, '-c', 'copy', '-metadata:s:v:0', 'alpha_mode=0', output],
        { timeout: 30_000 },
        (err) => (err ? reject(err) : resolve()),
      );
      const onAbort = () => child.kill('SIGTERM');
      cancel?.addEventListener('abort', onAbort, { once: true });
      child.once('close', () => cancel?.removeEventListener('abort', onAbort));
    });
    const remuxed = readFileSync(output);
    return remuxed.length > 0 ? remuxed : webm;
  } catch {
    return webm;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The size a free clip is drawn at. */
export const clipSize = (aspect: string): readonly [number, number] => (aspect === '9:16' ? [720, 1280] : aspect === '1:1' ? [1080, 1080] : [1280, 720]);

/** Runs `script(args)` in a hidden window, after `before`, and returns the WebM it records (as base64). */
export async function recordHidden(script: string, args: object, cancel: AbortSignal, before: readonly string[] = []): Promise<Buffer> {
  if (cancel.aborted) throw new Error('Cancelled.');
  const win = new BrowserWindow({
    show: false, width: 400, height: 300,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  const stop = () => { if (!win.isDestroyed()) win.destroy(); };
  cancel.addEventListener('abort', stop, { once: true });
  try {
    await win.loadURL('data:text/html,<!doctype html><canvas></canvas>');
    const b64 = await new Promise<string>((resolve, reject) => {
      const onGone = (_e: unknown, details: { readonly reason?: string }) =>
        reject(new Error(`Video renderer stopped (${details.reason ?? 'unknown'}).`));
      const onAbort = () => reject(new Error('Cancelled.'));
      win.webContents.once('render-process-gone', onGone);
      cancel.addEventListener('abort', onAbort, { once: true });
      const run = async () => {
        for (const code of before) await win.webContents.executeJavaScript(`${code}\n;0`, true);
        return win.webContents.executeJavaScript(`(${script})(${JSON.stringify(args)})`, true);
      };
      run()
        .then((res) => resolve(res as string), reject)
        .finally(() => {
          cancel.removeEventListener('abort', onAbort);
          if (!win.isDestroyed()) win.webContents.removeListener('render-process-gone', onGone);
        });
    });
    if (cancel.aborted) throw new Error('Cancelled.');
    return await remuxMotionWebm(Buffer.from(b64, 'base64'), cancel);
  } finally {
    cancel.removeEventListener('abort', stop);
    stop();
  }
}

/** Records the stills as a short film: slow push-ins and crossfades, then the logo and title on the brand's paper. */
export async function renderMotion(spec: MotionSpec, cancel: AbortSignal): Promise<Buffer> {
  if (cancel.aborted) throw new Error('Cancelled.');
  const [w, h] = clipSize(spec.aspect);
  return recordHidden(MOTION_SCRIPT, {
    w, h, seconds: spec.seconds,
    mimeCandidates: motionMimeCandidates(Boolean(spec.audio)),
    images: spec.images.map((f) => dataUrl(f, mimeOf(f))),
    logo: spec.logo ? dataUrl(spec.logo, mimeOf(spec.logo)) : null,
    audio: spec.audio ? dataUrl(spec.audio, mimeOf(spec.audio)) : null,
    title: spec.title ?? '', brand: spec.brand ?? '', camera: spec.camera ?? '',
    palette: spec.palette?.length ? spec.palette : ['#0a0a0a', '#e8e2d9', '#b8860b'],
  }, cancel);
}

/** Runs inside the hidden window. Kept as a string so it is not touched by the main-process bundler. */
const MOTION_SCRIPT = `async function (a) {
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('image')); i.src = src; });
  const imgs = await Promise.all(a.images.map(load));
  const logo = a.logo ? await load(a.logo) : null;
  const c = document.querySelector('canvas'); c.width = a.w; c.height = a.h;
  const g = c.getContext('2d', { alpha: false });
  const stream = c.captureStream(30);
  let ac = null;
  try {
    if (a.audio) {
      ac = new AudioContext();
      const buf = await ac.decodeAudioData(await (await fetch(a.audio)).arrayBuffer());
      const src = ac.createBufferSource(); src.buffer = buf;
      const gain = ac.createGain(); gain.gain.setValueAtTime(1, 0); gain.gain.linearRampToValueAtTime(0, a.seconds);
      const dest = ac.createMediaStreamDestination(); src.connect(gain).connect(dest);
      for (const t of dest.stream.getAudioTracks()) stream.addTrack(t);
      src.start();
    }
    const mime = (a.mimeCandidates || ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']).find((m) => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6e6 } : { videoBitsPerSecond: 6e6 });
    const chunks = []; rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    let recErr = null;
    const stopped = new Promise((ok, no) => {
      rec.onstop = () => (recErr ? no(recErr) : ok());
      rec.onerror = (e) => { recErr = e.error || new Error('MediaRecorder failed.'); no(recErr); };
    });
    const T = a.seconds;
    // A teaser: each still gets an equal share of the first ~65%; the logo card holds the rest.
    // Without a name or a logo it is a plain clip: only the stills, with no card and no fades, so clips can follow each other.
    const plain = imgs.length > 0 && !logo && !a.brand && !a.title;
    const endCard = plain ? 0 : imgs.length ? Math.min(T * 0.4, 3.6) : T;
    const per = imgs.length ? (T - endCard) / imgs.length : 0;
    const X = 0.6; // crossfade seconds
    const cover = (img, z, px, py) => {
      const s = Math.max(a.w / img.width, a.h / img.height) * z;
      const dw = img.width * s, dh = img.height * s;
      g.drawImage(img, (a.w - dw) / 2 + px * (dw - a.w) / 2, (a.h - dh) / 2 + py * (dh - a.h) / 2, dw, dh);
    };
    // Zoom, then which side of the picture shows (1: left or top), from the first frame to the last.
    const move = {
      'still': [1, 1, 0, 0, 0, 0], 'push-in': [1, 1.15, 0, 0, 0, 0], 'pull-back': [1.15, 1, 0, 0, 0, 0],
      'pan-left': [1.15, 1.15, -1, 1, 0, 0], 'pan-right': [1.15, 1.15, 1, -1, 0, 0], 'tilt-up': [1.15, 1.15, 0, 0, -1, 1], 'tilt-down': [1.15, 1.15, 0, 0, 1, -1],
    }[a.camera];
    const ease = (t) => t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t);
    const frame = (t) => {
      g.globalAlpha = 1; g.fillStyle = '#000'; g.fillRect(0, 0, a.w, a.h);
      imgs.forEach((img, i) => {
        const s = i * per, e = s + per + X;
        if (t < s || t > e) return;
        const k = Math.min(1, (t - s) / (plain && i === imgs.length - 1 ? per : e - s));
        g.globalAlpha = i === 0 ? (plain ? 1 : ease(t / X)) : ease((t - s) / X);
        if (move) { const at = (n) => move[n] + (move[n + 1] - move[n]) * k; cover(img, at(0), at(2), at(4)); return; }
        const dir = i % 2 ? -1 : 1;
        cover(img, 1.04 + 0.1 * k, dir * (k - 0.5) * 0.6, 0);
      });
      const cs = T - endCard;
      if (!plain && t >= cs) {
        g.globalAlpha = ease((t - cs) / X);
        g.fillStyle = a.palette[1] || '#e8e2d9'; g.fillRect(0, 0, a.w, a.h);
        const k = (t - cs) / endCard;
        const z = 0.94 + 0.06 * ease(k);
        if (logo) {
          const box = Math.min(a.w, a.h) * 0.62 * z;
          const s = Math.min(box / logo.width, box / logo.height);
          g.drawImage(logo, (a.w - logo.width * s) / 2, (a.h - logo.height * s) / 2 - a.h * 0.05, logo.width * s, logo.height * s);
        } else {
          g.fillStyle = a.palette[0]; g.textAlign = 'center'; g.font = '600 ' + Math.round(a.h * 0.12) + 'px Helvetica Neue, Arial, sans-serif';
          g.fillText(a.brand || '', a.w / 2, a.h * 0.48);
        }
        if (a.title) {
          g.globalAlpha = ease((t - cs - endCard * 0.35) / 0.8);
          g.fillStyle = a.palette[0]; g.textAlign = 'center'; g.font = '500 ' + Math.round(a.h * 0.04) + 'px Helvetica Neue, Arial, sans-serif';
          g.fillText(a.title, a.w / 2, a.h * 0.88);
        }
      }
      // Vignette and fade to black.
      g.globalAlpha = 1;
      const v = g.createRadialGradient(a.w / 2, a.h / 2, Math.min(a.w, a.h) * 0.35, a.w / 2, a.h / 2, Math.max(a.w, a.h) * 0.75);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.35)');
      g.fillStyle = v; g.fillRect(0, 0, a.w, a.h);
      const out = plain ? 0 : ease((t - (T - 0.6)) / 0.6);
      if (out > 0) { g.globalAlpha = out; g.fillStyle = '#000'; g.fillRect(0, 0, a.w, a.h); g.globalAlpha = 1; }
    };
    frame(0);
    rec.start(250);
    const t0 = performance.now();
    await new Promise((done) => {
      const iv = setInterval(() => {
        if (recErr || rec.state === 'inactive') { clearInterval(iv); done(); return; }
        const t = (performance.now() - t0) / 1000;
        frame(Math.min(t, T));
        if (t >= T) { clearInterval(iv); done(); }
      }, 1000 / 30);
    });
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
    let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  } finally {
    for (const t of stream.getTracks()) t.stop();
    if (ac) await ac.close().catch(() => undefined);
  }
}`;
