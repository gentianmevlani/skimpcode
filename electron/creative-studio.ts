/**
 * Creative mode backend: the open project's media, its saved edit and its landing brief.
 *
 * Everything lives in the project itself so it versions with git:
 *   .islx/creative/edit.json        the video edit (timeline)
 *   .islx/creative/recordings/*.webm screen recordings of the running app
 *   .islx/creative/exports/*         rendered edits (MP4, or WebM)
 *   .islx/creative/attachments/*     pictures and media attached to prompts
 *
 * Media is served to the renderer over `islx-media://` only for files inside a project the renderer
 * has listed (allowed roots) and only with a media extension.
 */
import { useScreenPicker } from './demo-recorder-host.js';
import { ipcMain, net, protocol, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCrew, type CrewAgent, type CrewBuild } from './creative-crew';
import { buildSite, juryShots, JURY_SCHEMA, type InspectReport, type SiteBuild } from './creative-site';
import { askSignedInAgent, claudeBinary, claudeRun, codexImage, codexRun, codexScore, renderMotion } from './creative-subscription';
import { serveRecording } from './creative-media';
import { landingFile, landingShown } from './workspace-templates';
import { FILM_SECONDS, filmPrompt, readFilm, readShot, shotPicture, type FilmRequest, type ShotPlan } from '../shared/storyboard';
import { directPrompt, readChanges, readEdit } from '../shared/film-edit';
import { synthWav } from './creative-synth';
import { clipPrice, type PricedModel } from './video-price';
import { renderMotionGraphic } from './creative-motion';
import { MOTION_MODEL, MOTION_SECONDS, motionPrompt, motionSeconds, readMotion, type MotionRecipe } from '../shared/motion';
import { spawnTree, stopTree } from '../shared/process-tree.mjs';

export const MEDIA_SCHEME = 'islx-media';
const KINDS: Readonly<Record<string, 'video' | 'image' | 'audio'>> = {
  '.mp4': 'video', '.mov': 'video', '.webm': 'video', '.m4v': 'video',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.svg': 'image', '.avif': 'image',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.ogg': 'audio', '.aac': 'audio',
};
const PAGE_EXT = new Set(['.html', '.css', '.js', '.woff', '.woff2', '.ttf', '.otf']);
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'out', 'coverage', '.turbo', '.cache', 'target', '.venv', 'vendor', 'Pods', 'DerivedData']);
const MAX_MEDIA = 600;
const MAX_WRITE = 2 * 1024 * 1024 * 1024;

export interface CreativeMedia { readonly path: string; readonly kind: 'video' | 'image' | 'audio'; readonly size: number; readonly mtime: number }

/** By what a file is, not its name. */
const imageExt = (b: Buffer) => b.length < 12 ? null : b.readUInt32BE(0) === 0x89504e47 ? '.png' : b.readUInt16BE(0) === 0xffd8 ? '.jpg' : b.toString('ascii', 8, 12) === 'WEBP' ? '.webp' : null;

/** Must run before app ready. */
export function registerCreativeScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);
}

const inside = (root: string, file: string) => {
  const rel = relative(root, file);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

/** tasteskill v2 (MIT), copied next to the built main process; Create websites are art-directed and measured with it. */
const SITE_SKILL = fileURLToPath(new URL('./site-taste', import.meta.url));
/** WholeStack's showcase landing pages: every Create website starts from one of them as its skeleton. */
const SITE_SHOWCASES = fileURLToPath(new URL('./site-showcases', import.meta.url));
/** SkimpCode's own measurement of a website: the skill's inspector in headless Chrome at 1440, 768 and 390 px. */
const inspectSite = (dir: string, cancel: AbortSignal) => new Promise<InspectReport>((done, fail) => {
  const child = spawnTree(process.execPath, [join(SITE_SKILL, 'scripts', 'inspect.mjs'), 'index.html', '--json'], {
    cwd: dir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = ''; let err = '';
  child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
  child.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-2000); });
  const stop = () => void stopTree(child);
  const timer = setTimeout(stop, 5 * 60_000);
  cancel.addEventListener('abort', stop, { once: true });
  child.on('error', (e) => { clearTimeout(timer); fail(e); });
  child.on('close', (code) => {
    clearTimeout(timer);
    cancel.removeEventListener('abort', stop);
    if (cancel.aborted) { fail(new Error('Cancelled.')); return; }
    try { done(JSON.parse(out) as InspectReport); } catch { fail(new Error((err.trim().split('\n').pop() || `the inspector exited with code ${code}`).slice(0, 280))); }
  });
});

/* ---------------- Create: generated media (Nano Banana, Grok, OpenRouter, Higgsfield, ElevenLabs) ---------------- */

export type CreateKind = 'image' | 'logo' | 'video' | 'song' | 'voice' | 'document' | 'site' | 'slides';
export type CreateProviderKey = 'google' | 'higgsfield' | 'elevenlabs' | 'openrouter' | 'xai';
export interface CreateRequest {
  readonly kind: CreateKind;
  readonly prompt: string;
  readonly aspect?: string;
  readonly model?: string;
  readonly seconds?: number;
  /** Voice id for a voice-over (the model's own voices; the first is its default). */
  readonly voice?: string;
  /** Project-relative image to edit (image kinds only). */
  readonly source?: string;
  /** Project-relative pictures a video starts and ends on (models with `frames`). */
  readonly start?: string;
  readonly end?: string;
  /** Project-relative pictures an image or video takes its style from. Not together with `start` or `end`. */
  readonly references?: readonly string[];
  /** The references are other shots of the same film: keep who and what is in them, not only their style. */
  readonly same?: boolean;
  /** The storyboard shot this picture or clip is. */
  readonly shot?: ShotPlan;
  readonly conversationId?: string;
  readonly by?: 'you' | 'agent';
  /** A motion graphics clip to record as it is, instead of writing one from the prompt. */
  readonly motion?: MotionRecipe;
  /** Internal: the Studio Drop this request belongs to. */
  readonly drop?: CreateDropTag;
  /** Internal: a video built locally from finished stills (a drop's teaser without a video key). */
  readonly compose?: { readonly images: readonly string[]; readonly logo?: string; readonly audio?: string; readonly title?: string; readonly brand?: string; readonly palette?: readonly string[] };
}

/** Roles in a Studio Drop, the coordinated asset pack one "launch a brand" prompt makes. */
export type DropRole = 'logo' | 'shot1' | 'shot2' | 'teaser' | 'jingle' | 'copy';
/** Shared identity every card of a drop is generated against. */
export interface BrandDNA { readonly brand: string; readonly palette: readonly string[]; readonly typography: string; readonly mood: string; readonly tagline?: string }
export interface CreateDropTag { readonly id: string; readonly role: DropRole; readonly parent?: DropRole; readonly dna: BrandDNA }
export interface CreateItem {
  readonly id: string;
  readonly kind: CreateKind;
  readonly prompt: string;
  readonly model: string;
  readonly conversationId?: string;
  readonly by: 'you' | 'agent';
  readonly status: 'running' | 'done' | 'failed';
  readonly createdAt: number;
  readonly aspect?: string;
  readonly source?: string;
  readonly start?: string;
  readonly end?: string;
  readonly references?: readonly string[];
  /** Requested length (video, song), kept so a failed card can be retried as asked. */
  readonly seconds?: number;
  readonly voice?: string;
  readonly path?: string;
  /** Slides (and websites made before the art director): the crew's plan and who is building which section (section HTML lives in `html`). */
  readonly build?: CrewBuild;
  /** Website: the art director's progress, then whether the page met its ISL contract (creative-site.ts). */
  readonly site?: SiteBuild;
  readonly html?: string;
  readonly error?: string;
  readonly drop?: CreateDropTag;
  readonly same?: boolean;
  readonly shot?: ShotPlan;
  /** A film being planned: what draws its pictures, then the item of each shot in order. */
  readonly film?: { readonly pictures: string; readonly shots: readonly string[] };
  /** A motion graphics clip's recipe, once it is written. */
  readonly motion?: MotionRecipe;
}

/** Model choices per kind; the first is the default. Values are the provider's model ids. */
/** 'codex': no paid key needed; runs on the user's ChatGPT plan through Codex, plus local rendering (creative-subscription.ts). */
export type CreateEngine = CreateProviderKey | 'codex';
/** `via`: the same model on OpenRouter, used when its own provider's key is missing. `voices`: a voice model's voices, default first.
 *  `frames`: the pictures a video model takes, 1 for a start, 2 for a start and an end (openrouter.ai/api/v1/videos/models). */
export interface CreateModelEntry { readonly id: string; readonly label: string; readonly provider: CreateEngine; readonly via?: string; readonly voices?: readonly string[]; readonly frames?: 1 | 2 }
const NANO_3 = { id: 'gemini-nano-banana-3', label: 'Nano Banana 3', provider: 'google', via: 'google/gemini-nano-banana-3' } as const;
const NANO_PRO = { id: 'gemini-3-pro-image', label: 'Nano Banana Pro', provider: 'google', via: 'google/gemini-3-pro-image' } as const;
const NANO_21 = { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1', provider: 'google', via: 'google/gemini-nano-banana-2.1' } as const;
const GROK_IMAGE = { id: 'grok-imagine-image-2.0', label: 'Grok Imagine 2.0', provider: 'xai', via: 'x-ai/grok-imagine-image-2.0' } as const;
const GPT_IMAGE = { id: 'openai/gpt-image-2.6-sunburst', label: 'GPT Image 2.6', provider: 'openrouter' } as const;
const CODEX_IMAGE = { id: 'codex-image', label: 'Codex Image · ChatGPT plan', provider: 'codex' } as const;
export const CREATE_MODELS: Readonly<Record<CreateKind, readonly CreateModelEntry[]>> = {
  image: [
    NANO_3, GROK_IMAGE, GPT_IMAGE,
    { id: 'black-forest-labs/flux-3-1-image', label: 'FLUX 3.1', provider: 'openrouter' },
    { id: 'bytedance-seed/seedream-5-5', label: 'Seedream 5.5', provider: 'openrouter' },
    NANO_21, NANO_PRO, CODEX_IMAGE,
  ],
  logo: [NANO_3, NANO_PRO, GROK_IMAGE, GPT_IMAGE, NANO_21, CODEX_IMAGE],
  video: [
    { id: 'grok-imagine-video-1.5', label: 'Grok Imagine Video 1.5', provider: 'xai', via: 'x-ai/grok-imagine-video-1.5', frames: 2 },
    { id: 'google/veo-3.1', label: 'Veo 3.1', provider: 'openrouter', frames: 2 },
    { id: 'bytedance/seedance-2.5/text-to-video', label: 'Seedance 2.5', provider: 'higgsfield', via: 'bytedance/seedance-2.5', frames: 2 },
    { id: 'runway/gen-4.5', label: 'Runway Gen-4.5', provider: 'openrouter', frames: 1 },
    { id: 'minimax/hailuo-3', label: 'MiniMax Hailuo 3', provider: 'openrouter', frames: 2 },
    { id: 'kling-video/v2.6/pro/text-to-video', label: 'Higgsfield · Kling 2.6 Pro', provider: 'higgsfield' },
    { id: 'kling-video/v3.0/std/text-to-video', label: 'Higgsfield · Kling 3.0', provider: 'higgsfield' },
    { id: 'islx-motion', label: 'SkimpCode Motion · Codex stills', provider: 'codex', frames: 2 },
    { id: MOTION_MODEL, label: 'Motion graphics · on this Mac', provider: 'codex' },
  ],
  song: [
    { id: 'google/lyria-4', label: 'Lyria 4', provider: 'openrouter' },
    { id: 'music_v2_5', label: 'ElevenLabs Music', provider: 'elevenlabs' },
    { id: 'google/lyria-3-clip-preview', label: 'Lyria 3 Clip · 30 s', provider: 'openrouter' },
    { id: 'islx-synth', label: 'SkimpCode Synth · Codex score', provider: 'codex' },
  ],
  voice: [
    { id: 'grok-voice-tts-1.0', label: 'Grok Voice', provider: 'xai', via: 'x-ai/grok-voice-tts-1.0', voices: ['eve', 'ara', 'rex', 'sal', 'leo'] },
    { id: 'elevenlabs/eleven-v4', label: 'ElevenLabs v4', provider: 'openrouter', voices: ['george', 'sarah', 'adam', 'alice', 'brian', 'charlie', 'daniel', 'jessica', 'laura', 'liam', 'lily', 'matilda', 'river', 'roger', 'will'] },
    { id: 'google/gemini-2.5-pro-tts', label: 'Gemini 2.5 Pro TTS', provider: 'openrouter', voices: ['Kore', 'Puck', 'Charon', 'Zephyr', 'Fenrir', 'Leda', 'Aoede', 'Orus'] },
    { id: 'microsoft/mai-voice-2.1', label: 'MAI-Voice 2.1', provider: 'openrouter', voices: ['en-US-Harper:MAI-Voice-2.1', 'en-US-Grant:MAI-Voice-2.1', 'en-US-Iris:MAI-Voice-2.1', 'en-US-Ethan:MAI-Voice-2.1', 'en-GB-Emily:MAI-Voice-2.1', 'en-GB-Harry:MAI-Voice-2.1'] },
    { id: 'macos-say', label: 'macOS voice · on this Mac', provider: 'codex' },
  ],
  document: [{ id: 'gemini-3.8-flash', label: 'Gemini Flash', provider: 'google' }, { id: 'codex-writer', label: 'Codex · ChatGPT plan', provider: 'codex' }],
  site: [{ id: 'islx-taste', label: 'Art director · Codex + tasteskill', provider: 'codex' }],
  slides: [{ id: 'islx-crew', label: 'Agent crew · Codex + Claude', provider: 'codex' }],
};
const PROVIDER_NAME: Readonly<Record<CreateProviderKey, string>> = { google: 'Google AI (Gemini)', higgsfield: 'Higgsfield', elevenlabs: 'ElevenLabs', openrouter: 'OpenRouter', xai: 'xAI (Grok)' };
const IMAGE_ASPECTS = new Set(['1:1', '16:9', '9:16', '4:3', '3:4', '4:5', '5:4', '3:2', '2:3', '21:9']);
const VIDEO_ASPECTS = new Set(['16:9', '9:16', '1:1']);
const MAX_BOARD = 300;
const MAX_TRASH = 50;
const GEN_TIMEOUT = 15 * 60_000;
const MIME_EXT: Readonly<Record<string, string>> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const EXT_MIME: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

async function failText(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } | string; detail?: unknown; message?: string };
    const msg = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message ?? (typeof j.detail === 'string' ? j.detail : null);
    if (msg) return `${res.status}: ${msg}`.slice(0, 300);
  } catch { /* not JSON */ }
  return `${res.status}: ${raw.slice(0, 200) || res.statusText}`;
}

const logoText = (prompt: string) => `Design a logo: ${prompt}. A clean, distinctive vector-style mark, centered on a plain background, no mockup, crisp edges, legible lettering if any.`;

const DROP_ROLES: readonly DropRole[] = ['logo', 'shot1', 'shot2', 'teaser', 'jingle', 'copy'];
interface DropPlan { readonly dna: BrandDNA; readonly prompts: Readonly<Record<DropRole, string>> }

/** One fast Gemini call: shared DNA plus one generator prompt per role, as JSON. */
async function planDrop(prompt: string, key: string | null, codex: (text: string, cancel: AbortSignal) => Promise<string>): Promise<DropPlan> {
  const ask = `You are the creative director planning a brand launch asset pack for: "${prompt}".
Return only JSON: {"brand": string (the brand name), "palette": [3 hex colors], "typography": string, "mood": string (lighting, materials, texture in under 15 words),
"logo": string, "shot1": string (hero product photo), "shot2": string (second product photo, different angle or scene), "teaser": string (10 second commercial; describe camera motion, opening on the hero product shot),
"jingle": string (15 second instrumental jingle: genre, BPM, instruments, feel), "copy": string (brand copy document: tagline, story, product descriptions)}.
Also "tagline": string (under 8 words).
Each prompt is a complete instruction for its generator, under 60 words. Do not repeat the palette in the prompts.`;
  const text = key
    ? (await geminiParts(key, CREATE_MODELS.document[0]!.id, { contents: [{ parts: [{ text: ask }] }], generationConfig: { responseMimeType: 'application/json' } }, 'v1beta', AbortSignal.timeout(20_000)))
      .map((p) => (typeof p.text === 'string' ? p.text : '')).join('')
    : await codex(`${ask}\nReply with only the JSON. Do not create any files.`, AbortSignal.timeout(5 * 60_000));
  const j = JSON.parse((/```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text).trim()) as Record<string, unknown>;
  const str = (v: unknown, max = 600) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const palette = Array.isArray(j.palette) ? j.palette.filter((c): c is string => typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c)).slice(0, 5) : [];
  const fb = fallbackPlan(prompt);
  return {
    dna: { brand: str(j.brand, 60) ?? fb.dna.brand, palette: palette.length ? palette : fb.dna.palette, typography: str(j.typography, 80) ?? fb.dna.typography, mood: str(j.mood, 160) ?? fb.dna.mood, tagline: str(j.tagline, 80) ?? fb.dna.tagline! },
    prompts: Object.fromEntries(DROP_ROLES.map((r) => [r, str(j[r]) ?? fb.prompts[r]])) as Record<DropRole, string>,
  };
}

/** Used when there is no Google key for the planner or it fails: a sound default pack from the prompt alone. */
export function fallbackPlan(prompt: string): DropPlan {
  const brand = /\b(?:called|named)\s+["“]?([\p{L}\p{N}&' .-]{1,40}?)["”]?(?=[,.;!]|$|\s+(?:with|for|that|in)\b)/iu.exec(prompt)?.[1]?.trim() ?? 'the brand';
  return {
    dna: { brand, palette: ['#0A0A0A', '#E8E2D9', '#B8860B'], typography: 'Swiss grotesque', mood: 'matte surfaces, warm tungsten rim light, 35mm grain', tagline: brand === 'the brand' ? '' : `${brand}.` },
    prompts: {
      logo: `Minimal vector logo for ${brand}: ${prompt}.`,
      shot1: `Hero product photo for ${brand}: ${prompt}. Studio still life, product centered.`,
      shot2: `Lifestyle product photo for ${brand} in use: ${prompt}. Different angle and setting from the hero shot.`,
      teaser: `10 second commercial teaser for ${brand}: opens on the hero product, slow push-in, ends on the brand name. ${prompt}.`,
      jingle: `15 second instrumental lo-fi jingle for ${brand}, 94 BPM, warm keys and soft drums, memorable hook.`,
      copy: `Brand copy for ${brand}: tagline, short brand story, three product descriptions. ${prompt}.`,
    },
  };
}

async function geminiParts(key: string, model: string, body: unknown, version: 'v1' | 'v1beta', cancel?: AbortSignal) {
  const res = await fetch(`https://generativelanguage.googleapis.com/${version}/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: within(5 * 60_000, cancel),
  });
  if (!res.ok) throw new Error(`Gemini ${await failText(res)}`);
  const json = (await res.json()) as { candidates?: { content?: { parts?: Record<string, unknown>[] } }[]; promptFeedback?: { blockReason?: string } };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  if (!parts.length) throw new Error(json.promptFeedback?.blockReason ? `Gemini blocked the prompt (${json.promptFeedback.blockReason}).` : 'Gemini returned nothing.');
  return parts;
}

/** A timeout that also ends when the user cancels the job. */
const within = (ms: number, cancel?: AbortSignal) => (cancel ? AbortSignal.any([cancel, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));
/** Sleep that a cancel cuts short. */
const pause = (ms: number, cancel: AbortSignal) => new Promise<void>((done, fail) => {
  if (cancel.aborted) { fail(new Error('Cancelled.')); return; }
  const stop = () => { clearTimeout(t); fail(new Error('Cancelled.')); };
  const t = setTimeout(() => { cancel.removeEventListener('abort', stop); done(); }, ms);
  cancel.addEventListener('abort', stop, { once: true });
});

/** `headers` (an API key) never follow a redirect. */
async function download(url: string, file: string, cancel?: AbortSignal, headers?: Record<string, string>): Promise<void> {
  if (new URL(url).protocol !== 'https:') throw new Error('Invalid video download URL.');
  const res = await fetch(url, { signal: within(5 * 60_000, cancel), ...(headers ? { headers, redirect: 'error' as const } : {}) });
  if (!res.ok) throw new Error(`Download ${await failText(res)}`);
  const video = Buffer.from(await res.arrayBuffer());
  if (video.toString('ascii', 4, 8) !== 'ftyp') throw new Error('The generator returned an invalid MP4.');
  writeFileSync(file, video);
}

/* ---- OpenRouter (one key: GPT Image, FLUX, Seedream, Veo, Runway, Lyria, ElevenLabs v4, Grok…) and xAI (Grok) ---- */
const OPENROUTER = 'https://openrouter.ai/api/v1';
const XAI = 'https://api.grok.com/v1';
const bearer = (key: string) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });
const audioExt = (b: Buffer) => b.length < 12 ? null : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' ? '.wav'
  : b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) ? '.mp3' : null;
/** xAI has no 4:5 / 5:4; the nearest it takes. */
const XAI_ASPECT: Readonly<Record<string, string>> = { '4:5': '3:4', '5:4': '4:3' };

/** POST JSON, fail with the API's own message. */
async function postJson(url: string, key: string, body: unknown, name: string, cancel: AbortSignal, ms = GEN_TIMEOUT): Promise<Response> {
  const res = await fetch(url, { method: 'POST', headers: bearer(key), redirect: 'error', body: JSON.stringify(body), signal: within(ms, cancel) });
  if (!res.ok) throw new Error(`${name} ${await failText(res)}`);
  return res;
}

/** A picture from the project, ready to send. */
interface Picture { readonly mime: string; readonly data: string }
const pictureUrl = (p: Picture) => ({ type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } });
const SAME_FILM = 'The attached picture is another shot of the same film. Keep the same people, products, place, light, colours and lens. Show the new moment described here, not a copy of that picture: ';
const STYLE_ONLY = 'Use the attached pictures only as a reference for style, colour, light and mood. Do not copy their subject or layout. Make this: ';

/** Text (and an optional photo to edit, or style references) to image bytes; both APIs answer `data[].b64_json`. */
async function genImage(api: 'openrouter' | 'xai', key: string, model: string, prompt: string, aspect: string, cancel: AbortSignal, pictures: readonly Picture[] = []): Promise<Buffer> {
  const res = api === 'xai'
    ? await postJson(`${XAI}/images/generations`, key, { model, prompt, aspect_ratio: XAI_ASPECT[aspect] ?? aspect, resolution: '2k', response_format: 'b64_json' }, 'xAI', cancel)
    : await postJson(`${OPENROUTER}/images`, key, {
      model, prompt, aspect_ratio: aspect,
      ...(pictures.length ? { input_references: pictures.map(pictureUrl) } : {}),
    }, 'OpenRouter', cancel);
  const b64 = ((await res.json()) as { data?: { b64_json?: string }[] }).data?.find((d) => d.b64_json)?.b64_json;
  if (!b64) throw new Error(`${api === 'xai' ? 'xAI' : 'OpenRouter'} returned no image.`);
  return Buffer.from(b64, 'base64');
}

interface VideoSpec extends PricedModel { readonly id: string; readonly supported_durations?: number[]; readonly supported_aspect_ratios?: string[]; readonly supported_resolutions?: string[]; readonly generate_audio?: boolean | null }
let videoCatalog: Promise<Map<string, VideoSpec>> | null = null;
/** OpenRouter's public video catalog: each model's own durations, shapes and resolutions. */
const videoModels = () => (videoCatalog ??= fetch(`${OPENROUTER}/videos/models`, { signal: AbortSignal.timeout(20_000) })
  .then((r) => (r.ok ? r.json() : { data: [] }))
  .then((j: { data?: VideoSpec[] }) => new Map((j.data ?? []).map((m) => [m.id, m])))
  .catch(() => { videoCatalog = null; return new Map<string, VideoSpec>(); }));
/** The supported duration nearest to the one asked for. */
export const nearest = (want: number, options: readonly number[]) => options.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));

interface VideoPictures { readonly start?: Picture; readonly end?: Picture; readonly references: readonly Picture[] }
/** Text and pictures to MP4: submit, poll until done, download. Pictures go to OpenRouter only (see `run`). */
async function genVideo(api: 'openrouter' | 'xai', key: string, model: string, prompt: string, aspect: string, seconds: number, file: string, cancel: AbortSignal, pictures: VideoPictures): Promise<void> {
  const deadline = Date.now() + GEN_TIMEOUT;
  const poll = async (url: string, name: string) => {
    if (Date.now() > deadline) throw new Error(`${name} did not finish in 15 minutes.`);
    await pause(5000, cancel);
    const res = await fetch(url, { headers: bearer(key), redirect: 'error', signal: within(30_000, cancel) });
    if (!res.ok) throw new Error(`${name} ${await failText(res)}`);
    return res.json();
  };
  if (api === 'xai') {
    const sub = (await (await postJson(`${XAI}/videos/generations`, key, {
      model, prompt, duration: Math.min(15, Math.max(1, Math.round(seconds))), aspect_ratio: XAI_ASPECT[aspect] ?? aspect, resolution: '1080p',
    }, 'xAI', cancel, 60_000)).json()) as { request_id?: string };
    if (!sub.request_id || !/^[\w-]+$/.test(sub.request_id)) throw new Error('xAI returned no video job.');
    for (;;) {
      const job = (await poll(`${XAI}/videos/${sub.request_id}`, 'xAI')) as { status?: string; video?: { url?: string }; error?: unknown };
      if (job.status === 'done' && job.video?.url) return download(job.video.url, file, cancel);
      if (job.status && /fail|expired|cancel/i.test(job.status)) throw new Error(`xAI video ${job.status}${typeof job.error === 'string' ? ` (${job.error})` : ''}.`);
    }
  }
  const spec = (await videoModels()).get(model);
  const durations = spec?.supported_durations?.filter((n) => n > 0) ?? [];
  const body = {
    model, prompt,
    ...(durations.length ? { duration: nearest(seconds, durations) } : {}),
    ...(spec?.supported_aspect_ratios?.length ? { aspect_ratio: spec.supported_aspect_ratios.includes(aspect) ? aspect : spec.supported_aspect_ratios[0] } : {}),
    ...(spec?.supported_resolutions?.includes('1080p') ? { resolution: '1080p' } : {}),
    ...(spec?.generate_audio ? { generate_audio: true } : {}),
    ...(pictures.start || pictures.end ? { frame_images: [
      ...(pictures.start ? [{ ...pictureUrl(pictures.start), frame_type: 'first_frame' }] : []),
      ...(pictures.end ? [{ ...pictureUrl(pictures.end), frame_type: 'last_frame' }] : []),
    ] } : pictures.references.length ? { input_references: pictures.references.map(pictureUrl) } : {}),
  };
  const ours = `${OPENROUTER}/videos/`;
  let job = (await (await postJson(`${OPENROUTER}/videos`, key, body, 'OpenRouter', cancel, 60_000)).json()) as { status?: string; polling_url?: string; unsigned_urls?: string[]; error?: unknown };
  const pollUrl = job.polling_url;
  for (;;) {
    if (job.status === 'completed') {
      const url = job.unsigned_urls?.[0];
      if (!url?.startsWith(ours)) throw new Error('OpenRouter finished without a video URL.');
      return download(url, file, cancel, bearer(key));
    }
    if (job.status && /fail|cancel|expired/i.test(job.status)) throw new Error(`OpenRouter video ${job.status}${typeof job.error === 'string' ? ` (${job.error})` : ''}.`);
    if (!pollUrl?.startsWith(ours)) throw new Error('Invalid OpenRouter polling URL.');
    job = (await poll(pollUrl, 'OpenRouter')) as typeof job;
  }
}

/** Text to speech. Gemini TTS answers WAV only; the rest MP3. */
async function genSpeech(api: 'openrouter' | 'xai', key: string, model: string, text: string, voice: string | undefined, cancel: AbortSignal): Promise<Buffer> {
  const res = api === 'xai'
    ? await postJson(`${XAI}/tts`, key, { text, voice_id: voice ?? 'eve', language: 'auto' }, 'xAI', cancel)
    : await postJson(`${OPENROUTER}/audio/speech`, key, { model, input: text, ...(voice ? { voice } : {}), response_format: /gemini/.test(model) ? 'wav' : 'mp3' }, 'OpenRouter', cancel);
  return Buffer.from(await res.arrayBuffer());
}

/** Lyria on OpenRouter: chat completions that stream the song as base64 audio chunks. */
async function genMusic(key: string, model: string, prompt: string, seconds: number, cancel: AbortSignal): Promise<Buffer> {
  const res = await postJson(`${OPENROUTER}/chat/completions`, key, {
    model, modalities: ['audio', 'text'], stream: true,
    messages: [{ role: 'user', content: `${prompt}\n\nLength: about ${seconds} seconds.` }],
  }, 'OpenRouter', cancel);
  if (!res.body) throw new Error('OpenRouter returned no audio stream.');
  const chunks: Buffer[] = [];
  const decoder = new TextDecoder();
  let buf = '';
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(part, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const data = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (!data || data === '[DONE]') continue;
      let chunk: { choices?: { delta?: { audio?: { data?: string } } }[]; error?: { message?: string } };
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.error) throw new Error(`OpenRouter: ${chunk.error.message ?? 'music generation failed'}`.slice(0, 300));
      const b64 = chunk.choices?.[0]?.delta?.audio?.data;
      if (b64) chunks.push(Buffer.from(b64, 'base64'));
    }
  }
  return Buffer.concat(chunks);
}

export interface CreativeStudio {
  /** Starts a generation and returns its running board item plus a promise for the finished one. */
  generate(root: string, req: CreateRequest): { readonly item: CreateItem; readonly done: Promise<CreateItem> };
}

export function registerCreativeStudio(opts: { readonly key?: (p: CreateProviderKey) => string | null } = {}): CreativeStudio {
  const roots = new Set<string>();
  const projectRoot = (raw: unknown): string => {
    if (typeof raw !== 'string' || !raw || !isAbsolute(raw)) throw new Error('Open a project first.');
    const root = resolve(raw);
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('That project folder is not available.');
    roots.add(root);
    return root;
  };
  const pictureFile = (root: string, rel: string): string => {
    const file = typeof rel === 'string' ? resolve(root, rel) : '';
    if (!file || !inside(root, file) || !EXT_MIME[extname(file).toLowerCase()] || !existsSync(file)) throw new Error('Pictures must be PNG, JPEG or WebP files inside the project.');
    return file;
  };
  const picture = (root: string, rel: string): Picture => {
    const file = pictureFile(root, rel);
    return { mime: EXT_MIME[extname(file).toLowerCase()]!, data: readFileSync(file).toString('base64') };
  };
  /** An image's own prompt, told what its references are for. */
  const imagePrompt = (item: CreateItem, req: CreateRequest) => `${req.references?.length && !req.source ? (req.same ? SAME_FILM : STYLE_ONLY) : ''}${item.kind === 'logo' ? logoText(item.prompt) : item.prompt}`;
  /** Copies pictures into a job's folder, where Codex can open them, and says so in its prompt. */
  const lend = (root: string, job: string, references: readonly string[] = []) => {
    const names = references.map((rel, n) => {
      const src = pictureFile(root, rel);
      const name = `reference-${n + 1}${extname(src).toLowerCase()}`;
      writeFileSync(join(job, name), readFileSync(src));
      return `./${name}`;
    });
    return names.length ? `\n\nThe attached pictures are ${names.join(', ')}.` : '';
  };
  const imagePictures = (req: CreateRequest) => [...(req.source ? [req.source] : []), ...(req.references ?? [])];
  const creativeDir = (root: string, ...parts: string[]) => {
    const dir = join(root, '.islx', 'creative', ...parts);
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  const serve = (file: string, request: Request): Promise<Response> => {
    const kind = KINDS[extname(file).toLowerCase()];
    if (kind === 'video' || kind === 'audio') return serveRecording(file, request);
    // CORS so the export canvas stays origin-clean (MediaRecorder refuses a tainted canvas).
    return net.fetch(pathToFileURL(file).toString(), { headers: request.headers }).then((res) => {
      const headers = new Headers(res.headers);
      headers.set('Access-Control-Allow-Origin', '*');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    });
  };
  protocol.handle(MEDIA_SCHEME, (request) => {
    const url = new URL(request.url);
    // islx-media://template/<slug>/<file>: the landings Tools shows, from the app's own folder.
    if (url.host === 'template') {
      const found = landingFile(url.pathname);
      if (found === null) return new Response('Not found', { status: 404 });
      const page = landingShown(found);
      return page === null ? serve(found as string, request) : new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    // islx-media://file/<encodeURIComponent(absolute path)>
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    const file = resolve(decoded);
    // Pages Create wrote (documents, websites, decks) are served too, with a website's own styles, scripts and fonts,
    // so they can be previewed and downloaded; nothing else outside the media kinds.
    const page = PAGE_EXT.has(extname(file).toLowerCase()) && [...roots].some((root) => inside(join(root, '.islx', 'creative', 'create'), file));
    const allowed = (KINDS[extname(file).toLowerCase()] || page) && [...roots].some((root) => inside(root, file)) && existsSync(file);
    if (!allowed) return new Response('Not found', { status: 404 });
    return serve(file, request);
  });

  // Screen recording of the running app: the macOS picker chooses the window or screen.
  useScreenPicker();

  const list = (root: string): CreativeMedia[] => {
    const out: CreativeMedia[] = [];
    const walk = (dir: string, depth: number) => {
      if (out.length >= MAX_MEDIA || depth > 8) return;
      let names: string[];
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        if (out.length >= MAX_MEDIA) return;
        if (SKIP.has(name) || (name.startsWith('.') && name !== '.islx' && name !== 'creative')) continue;
        const full = join(dir, name);
        let st;
        try { st = statSync(full); } catch { continue; }
        if (st.isDirectory()) walk(full, depth + 1);
        else {
          const kind = KINDS[extname(name).toLowerCase()];
          if (kind && st.size > 0) out.push({ path: relative(root, full).split(sep).join('/'), kind, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    walk(root, 0);
    return out.sort((a, b) => b.mtime - a.mtime);
  };

  const brief = (root: string) => {
    const read = (name: string) => { try { return readFileSync(join(root, name), 'utf8'); } catch { return ''; } };
    let pkg: Record<string, unknown> = {};
    try { pkg = JSON.parse(read('package.json') || '{}'); } catch { pkg = {}; }
    const deps = { ...(pkg.dependencies as object ?? {}), ...(pkg.devDependencies as object ?? {}) } as Record<string, string>;
    const framework = deps.next ? 'Next.js' : deps.astro ? 'Astro' : deps['@sveltejs/kit'] ? 'SvelteKit' : deps.nuxt ? 'Nuxt' : deps.vite ? 'Vite' : deps.react ? 'React' : existsSync(join(root, 'index.html')) ? 'Static HTML' : 'Unknown';
    const readme = (read('README.md') || read('readme.md')).replace(/\r/g, '');
    const title = /^#\s+(.+)$/m.exec(readme)?.[1]?.trim();
    const paragraph = readme.split(/\n{2,}/).map((p) => p.trim()).find((p) => p && !p.startsWith('#') && !p.startsWith('![') && !p.startsWith('<')) ?? '';
    return {
      name: String(pkg.name ?? title ?? basename(root)),
      description: String(pkg.description ?? paragraph).slice(0, 600),
      framework,
    };
  };

  /* ---- Create board: .islx/creative/create/board.json, newest first ---- */
  /** Jobs running in this process, each with the controller that cancels it. */
  const active = new Map<string, AbortController>();
  const boardFile = (root: string) => join(creativeDir(root, 'create'), 'board.json');
  const readBoard = (root: string): CreateItem[] => {
    return (readSaved<CreateItem[]>(boardFile(root), 'Create board', Array.isArray) ?? []).filter((i) => i && typeof i.id === 'string');
  };
  const PROJECT_FILE = { mode: 0o644, indent: 1 };
  const writeBoard = (root: string, items: readonly CreateItem[]) => writeSaved(boardFile(root), items.slice(0, MAX_BOARD), PROJECT_FILE);
  const trashFile = (root: string) => join(creativeDir(root, 'create', '.trash'), 'trash.json');
  const readTrash = (root: string): CreateItem[] => {
    return (readSaved<CreateItem[]>(trashFile(root), 'deleted Create items', Array.isArray) ?? []).filter((i) => i && typeof i.id === 'string');
  };
  /** What an item owns on disk: a website its folder (create/<id>/), anything else its one file. */
  const owned = (root: string, item: CreateItem) => {
    const file = resolve(root, item.path!);
    return basename(dirname(file)) === item.id ? dirname(file) : file;
  };
  const putItem = (root: string, item: CreateItem) => writeBoard(root, [item, ...readBoard(root).filter((i) => i.id !== item.id)]);
  const patchItem = (root: string, id: string, patch: Partial<CreateItem>): CreateItem => {
    const items = readBoard(root);
    const at = items.findIndex((i) => i.id === id);
    if (at < 0) return { id, ...patch } as CreateItem;
    const next = { ...items[at]!, ...patch } as CreateItem;
    items[at] = next;
    writeBoard(root, items);
    return next;
  };
  /** Motion clips are recorded as they play, so they render one at a time. */
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(job: () => Promise<T>): Promise<T> => {
    const mine = turn.then(job);
    turn = mine.catch(() => undefined);
    return mine;
  };
  /** The same kinds without a paid key: Codex on the ChatGPT plan, then local rendering. */
  const runOnPlan = async (root: string, item: CreateItem, req: CreateRequest, cancel: AbortSignal, dir: string, rel: (f: string) => string): Promise<Partial<CreateItem>> => {
    const job = creativeDir(root, 'create', '.jobs', item.id);
    try {
      if (item.kind === 'image' || item.kind === 'logo') {
        const src = req.source ? pictureFile(root, req.source) : undefined;
        const source = src && `source${extname(src).toLowerCase()}`;
        if (src) writeFileSync(join(job, source!), readFileSync(src));
        const text = `${imagePrompt(item, req)}${lend(root, job, req.references)}`;
        const png = await codexImage(job, text, item.aspect ?? '1:1', cancel, source);
        const file = join(dir, `${item.id}.png`);
        renameSync(png, file);
        return { path: rel(file) };
      }
      if (item.kind === 'site') {
        // The page lives in its own folder (index.html, assets/, site.json); the agent works there with the skill.
        const site = creativeDir(root, 'create', item.id);
        // Codex's shell gets a `node` for the skill's scripts: this app's Electron, run as Node.
        const bin = join(job, 'bin');
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(bin, 'node'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`, { mode: 0o755 });
        const env = { ...process.env, PATH: `${bin}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || '/usr/bin:/bin'}` };
        const build = await buildSite({
          dir: site, prompt: item.prompt, skill: SITE_SKILL, showcases: SITE_SHOWCASES, cancel,
          agent: (text, c, round) => codexRun(site, text, c, 'medium', { network: true, env, timeoutMs: (round === 1 ? 20 : 10) * 60_000 }),
          // A fresh Codex turn that sees only the screenshots: it did not build the page, and it cannot change it.
          juror: (text, c) => {
            const schema = join(site, '.taste-skill', 'jury-schema.json');
            writeFileSync(schema, JSON.stringify(JURY_SCHEMA));
            const shots = juryShots(site);
            if (!shots.length) return Promise.reject(new Error('the inspector left no screenshots'));
            return codexRun(site, text, c, 'high', { readOnly: true, images: shots, outputSchema: schema, timeoutMs: 10 * 60_000 });
          },
          inspect: inspectSite,
          onProgress: (b) => { if (!cancel.aborted) patchItem(root, item.id, { site: b }); },
        });
        return { path: rel(join(site, 'index.html')), site: build };
      }
      if (item.kind === 'slides') {
        const format = item.kind;
        // Claude and Codex share the work; Claude's sections fall back to Codex when its plan is out.
        let claudeOut = !claudeBinary();
        const codex = (n: number) => (text: string, c: AbortSignal) => codexRun(join(job, `codex-${n}`), text, c);
        const claude = (text: string, c: AbortSignal) => (claudeOut ? codex(9)(text, c) : claudeRun(join(job, 'claude'), text, c).catch((err) => {
          if (c.aborted) throw err;
          claudeOut = true;
          return codex(9)(text, c);
        }));
        const agents: CrewAgent[] = claudeOut
          ? [{ name: 'Codex', run: codex(1) }, { name: 'Codex 2', run: codex(2) }, { name: 'Codex 3', run: codex(3) }]
          : [{ name: 'Codex', run: codex(1) }, { name: 'Claude', run: claude }, { name: 'Codex 2', run: codex(2) }];
        const slim = (b: CrewBuild): CrewBuild => ({ ...b, sections: b.sections.map(({ html: _h, ...rest }) => ({ ...rest })) });
        const { build, html } = await buildCrew({
          format, prompt: item.prompt, planner: codex(0), agents, cancel,
          onProgress: (b, page) => { if (!cancel.aborted) patchItem(root, item.id, { build: slim(b), html: page }); },
        });
        const file = join(dir, `${item.id}.html`);
        writeFileSync(file, html);
        return { path: rel(file), html, build: slim(build) };
      }
      if (item.kind === 'document') {
        const text = await codexRun(job, `Write this document: ${item.prompt}\n\nReply with only one complete, self-contained HTML file with inline CSS (no scripts, no external assets), laid out to print well on one or two Letter pages, with refined typography. Use placeholders like [Your Name] for facts you were not given. Do not create any files.`, cancel);
        const html = (/```(?:html)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text).trim().replace(/<script[\s\S]*?<\/script>/gi, '');
        if (!/<(html|body|div|h1|section)/i.test(html)) throw new Error('Codex did not return a document.');
        const file = join(dir, `${item.id}.html`);
        writeFileSync(file, html);
        return { path: rel(file), html: html.slice(0, 200_000) };
      }
      if (item.kind === 'voice') {
        // No key: the Mac's own voice. Text goes in on stdin so it is never read as a flag.
        if (process.platform !== 'darwin') throw new Error('The on-device voice needs macOS; add an xAI or OpenRouter key for Grok Voice.');
        const file = join(dir, `${item.id}.m4a`);
        await new Promise<void>((done, fail) => {
          const child = spawnTree('/usr/bin/say', ['-o', file, '--data-format=aac', '-f', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
          let err = '';
          child.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-500); });
          const stop = () => void stopTree(child);
          cancel.addEventListener('abort', stop, { once: true });
          child.on('error', fail);
          child.on('close', (code) => {
            cancel.removeEventListener('abort', stop);
            if (cancel.aborted) fail(new Error('Cancelled.'));
            else if (code === 0 && existsSync(file)) done();
            else fail(new Error(err.trim() || `say exited with code ${code}`));
          });
          child.stdin.end(item.prompt);
        });
        return { path: rel(file) };
      }
      if (item.kind === 'song') {
        const seconds = Math.min(120, Math.max(5, Math.round(req.seconds ?? 30)));
        const score = await codexScore(job, item.prompt, seconds, cancel);
        const file = join(dir, `${item.id}.wav`);
        writeFileSync(file, synthWav(score, seconds));
        return { path: rel(file) };
      }
      if (item.model === MOTION_MODEL) {
        const wanted = item.seconds ?? 5;
        const seconds = MOTION_SECONDS.reduce((a, b) => (Math.abs(b - wanted) < Math.abs(a - wanted) ? b : a));
        const aspect = item.aspect ?? '16:9';
        const motion = item.motion ?? await askSignedInAgent(motionPrompt(item.prompt, seconds, aspect), (answer) => readMotion(answer, seconds, aspect));
        if (cancel.aborted) throw new Error('Cancelled.');
        // Kept before it is recorded, so a retry does not ask again.
        patchItem(root, item.id, { motion, seconds });
        const file = join(dir, `${item.id}.webm`);
        writeFileSync(file, await inTurn(() => renderMotionGraphic(motion, cancel)));
        return { path: rel(file) };
      }
      // video: animate the start and end pictures, finished stills (a drop's teaser) or a fresh Codex still in the references' style.
      const seconds = Math.min(20, Math.max(4, Math.round(req.seconds ?? 8)));
      const c = req.compose;
      const given = [req.start, req.end].filter((f): f is string => Boolean(f)).map((f) => pictureFile(root, f));
      const images = given.length ? given : c?.images.length ? c.images.map((f) => resolve(root, f))
        : [await codexImage(job, `${req.references?.length ? STYLE_ONLY : ''}Cinematic film still: ${item.prompt}${lend(root, job, req.references)}`, item.aspect ?? '16:9', cancel)];
      const webm = await inTurn(() => renderMotion({
        images, seconds, aspect: item.aspect ?? '16:9', ...(req.shot ? { camera: req.shot.camera } : {}),
        ...(c?.logo ? { logo: resolve(root, c.logo) } : {}), ...(c?.audio ? { audio: resolve(root, c.audio) } : {}),
        ...(c?.title ? { title: c.title } : {}), ...(c?.brand ? { brand: c.brand } : {}), ...(c?.palette ? { palette: c.palette } : {}),
      }, cancel));
      const file = join(dir, `${item.id}.webm`);
      writeFileSync(file, webm);
      return { path: rel(file) };
    } finally {
      rmSync(job, { recursive: true, force: true });
    }
  };
  /** A request's model: the one asked for, else the first the user has a key for, else the ChatGPT-plan engine. */
  const pickModel = (kind: CreateKind, id?: string) => {
    const models = CREATE_MODELS[kind];
    if (id) {
      const selected = models.find((m) => m.id === id);
      if (!selected) throw new Error(`Unknown ${kind} generator. Choose an available model.`);
      return selected;
    }
    return models.find((m) => m.provider === 'codex' || Boolean(opts.key?.(m.provider)) || Boolean(m.via && opts.key?.('openrouter'))) ?? models[0]!;
  };
  const needKey = (p: CreateProviderKey, orOpenRouter = false) => {
    const k = opts.key?.(p);
    if (!k) throw new Error(`Add a ${PROVIDER_NAME[p]} key${orOpenRouter ? ' or an OpenRouter key' : ''} in Settings › Providers & keys.`);
    return k;
  };

  /** Generators on OpenRouter or xAI: one call shape per kind (genImage, genVideo, genSpeech, genMusic). */
  const runMedia = async (root: string, item: CreateItem, req: CreateRequest, cancel: AbortSignal, dir: string, rel: (f: string) => string,
    api: 'openrouter' | 'xai', key: string, model: string): Promise<Partial<CreateItem>> => {
    const saveAudio = (audio: Buffer) => {
      const ext = audioExt(audio);
      if (!ext) throw new Error('The generator returned invalid audio.');
      const file = join(dir, `${item.id}${ext}`);
      writeFileSync(file, audio);
      return { path: rel(file) };
    };
    if (item.kind === 'image' || item.kind === 'logo') {
      const pictures = imagePictures(req).map((f) => picture(root, f));
      if (pictures.length && api === 'xai') throw new Error('Grok uses pictures on OpenRouter: add an OpenRouter key, or pick Nano Banana.');
      const bytes = await genImage(api, key, model, imagePrompt(item, req), item.aspect ?? '1:1', cancel, pictures);
      const ext = imageExt(bytes);
      if (!ext) throw new Error('The generator returned invalid image data.');
      const file = join(dir, `${item.id}${ext}`);
      writeFileSync(file, bytes);
      return { path: rel(file) };
    }
    if (item.kind === 'video') {
      const file = join(dir, `${item.id}.mp4`);
      const pictures = {
        ...(req.start ? { start: picture(root, req.start) } : {}), ...(req.end ? { end: picture(root, req.end) } : {}),
        references: (req.references ?? []).map((f) => picture(root, f)),
      };
      const text = pictures.references.length ? `${STYLE_ONLY}${item.prompt}` : item.prompt;
      await genVideo(api, key, model, text, item.aspect ?? '16:9', req.seconds ?? 8, file, cancel, pictures);
      return { path: rel(file) };
    }
    if (item.kind === 'voice') return saveAudio(await genSpeech(api, key, model, item.prompt, item.voice, cancel));
    if (item.kind === 'song' && api === 'openrouter') {
      return saveAudio(await genMusic(key, model, item.prompt, Math.min(300, Math.max(10, Math.round(req.seconds ?? 30))), cancel));
    }
    throw new Error(`This generator cannot make a ${item.kind}.`);
  };

  const run = async (root: string, item: CreateItem, req: CreateRequest, cancel: AbortSignal): Promise<Partial<CreateItem>> => {
    const dir = creativeDir(root, 'create');
    const rel = (file: string) => relative(root, file).split(sep).join('/');
    const model = CREATE_MODELS[item.kind].find((m) => m.id === item.model)!;
    if (model.provider === 'codex') return runOnPlan(root, item, req, cancel, dir, rel);
    // A model runs on its own provider's key, else on OpenRouter as its `via` model (Grok with pictures always does, and so does any video with pictures: the others want them at a public address).
    const own = opts.key?.(model.provider) ?? null;
    const pictured = Boolean(req.start || req.end || req.references?.length || req.source);
    const viaKey = model.via && (!own || (pictured && (model.provider === 'xai' || item.kind === 'video'))) ? opts.key?.('openrouter') ?? null : null;
    if (pictured && item.kind === 'video' && !viaKey && model.provider !== 'openrouter') throw new Error(`${model.label} uses pictures on OpenRouter. Add an OpenRouter key, or remove the pictures.`);
    if (viaKey) return runMedia(root, item, req, cancel, dir, rel, 'openrouter', viaKey, model.via!);
    if (model.provider === 'openrouter' || model.provider === 'xai') {
      return runMedia(root, item, req, cancel, dir, rel, model.provider, own ?? needKey(model.provider, Boolean(model.via)), model.id);
    }
    const key = own ?? needKey(model.provider, Boolean(model.via));
    if (item.kind === 'image' || item.kind === 'logo') {
      const parts: Record<string, unknown>[] = [
        { text: imagePrompt(item, req) },
        ...imagePictures(req).map((f) => picture(root, f)).map((p) => ({ inline_data: { mime_type: p.mime, data: p.data } })),
      ];
      const out = await geminiParts(key, model.id, {
        contents: [{ parts }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: item.aspect ?? '1:1', imageSize: '2K' } },
      }, 'v1', cancel);
      const img = out.map((p) => (p.inlineData ?? p.inline_data) as { mimeType?: string; mime_type?: string; data?: string } | undefined).find((d) => d?.data);
      if (!img?.data) throw new Error(String(out.find((p) => typeof p.text === 'string')?.text ?? 'Gemini returned no image.').slice(0, 300));
      const ext = MIME_EXT[img.mimeType ?? img.mime_type ?? ''];
      const bytes = Buffer.from(img.data, 'base64');
      if (!ext || bytes.length < 12 || !(ext === '.png' ? bytes.readUInt32BE(0) === 0x89504e47
        : ext === '.jpg' ? bytes.readUInt16BE(0) === 0xffd8 : bytes.toString('ascii', 8, 12) === 'WEBP')) {
        throw new Error('Gemini returned invalid image data.');
      }
      const file = join(dir, `${item.id}${ext}`);
      writeFileSync(file, bytes);
      return { path: rel(file) };
    }
    if (item.kind === 'document') {
      const out = await geminiParts(key, model.id, {
        contents: [{ parts: [{ text: `Write this document: ${item.prompt}\n\nReturn one complete, self-contained HTML file with inline CSS only (no scripts, no external assets), laid out to print well on one or two Letter pages, with refined typography. Use placeholders like [Your Name] for facts you were not given. Return only the HTML.` }] }],
      }, 'v1beta', cancel);
      const text = out.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
      const html = (/```(?:html)?\s*([\s\S]*?)```/.exec(text)?.[1] ?? text).trim().replace(/<script[\s\S]*?<\/script>/gi, '');
      if (!/<(html|body|div|h1|section)/i.test(html)) throw new Error('Gemini did not return a document.');
      const file = join(dir, `${item.id}.html`);
      writeFileSync(file, html);
      return { path: rel(file), html: html.slice(0, 200_000) };
    }
    if (item.kind === 'song') {
      const seconds = Math.min(300, Math.max(10, Math.round(req.seconds ?? 30)));
      const res = await fetch('https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128', {
        method: 'POST',
        headers: { 'xi-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: item.prompt, music_length_ms: seconds * 1000, model_id: model.id }),
        signal: within(GEN_TIMEOUT, cancel),
      });
      if (!res.ok) throw new Error(`ElevenLabs ${await failText(res)}`);
      const file = join(dir, `${item.id}.mp3`);
      const audio = Buffer.from(await res.arrayBuffer());
      if (audio.length < 4 || (audio.toString('ascii', 0, 3) !== 'ID3' && !(audio[0] === 0xff && (audio[1]! & 0xe0) === 0xe0))) {
        throw new Error('ElevenLabs returned invalid MP3 audio.');
      }
      writeFileSync(file, audio);
      return { path: rel(file) };
    }
    // video: Higgsfield queues the job; poll its status_url until it completes.
    const auth = { authorization: `Key ${key}`, 'content-type': 'application/json' };
    const submit = await fetch(`https://api.higgsfield.ai/${model.id}`, {
      method: 'POST',
      headers: { ...auth, 'idempotency-key': item.id },
      // Seedance takes any 4-30s length and generate_audio; Kling takes 5 or 10s and sound: 'on'.
      body: JSON.stringify(model.id.startsWith('bytedance/seedance')
        ? { prompt: item.prompt, duration: Math.min(30, Math.max(4, Math.round(req.seconds ?? 5))), aspect_ratio: item.aspect ?? '16:9', resolution: '1080p', generate_audio: true }
        : { prompt: item.prompt, duration: (req.seconds ?? 5) > 7 ? 10 : 5, aspect_ratio: item.aspect ?? '16:9', sound: 'on' }),
      signal: within(60_000, cancel),
    });
    if (!submit.ok) throw new Error(`Higgsfield ${await failText(submit)}`);
    let job = (await submit.json()) as { status?: string; status_url?: string; request_id?: string; video?: { url?: string }; error?: string };
    const statusUrl = job.status_url ?? (job.request_id ? `https://api.higgsfield.ai/requests/${job.request_id}/status` : null);
    const deadline = Date.now() + GEN_TIMEOUT;
    while (!job.video?.url) {
      if (job.status && /fail|nsfw|cancel/i.test(job.status)) throw new Error(`Higgsfield: ${job.status}${job.error ? ` (${job.error})` : ''}`);
      if (job.status === 'completed') throw new Error('Higgsfield finished without a video URL.');
      if (!statusUrl || new URL(statusUrl).origin !== 'https://api.higgsfield.ai') throw new Error('Invalid Higgsfield status URL.');
      if (Date.now() > deadline) throw new Error('Higgsfield did not finish in 15 minutes.');
      await pause(5000, cancel);
      const poll = await fetch(statusUrl, { headers: auth, redirect: 'error', signal: within(30_000, cancel) });
      if (!poll.ok) throw new Error(`Higgsfield ${await failText(poll)}`);
      job = (await poll.json()) as typeof job;
    }
    const file = join(dir, `${item.id}.mp4`);
    await download(job.video.url, file, cancel);
    return { path: rel(file) };
  };

  /** `gate`: work this job waits for before it runs (a drop's plan, or the cards it builds on); it returns the final request. */
  const generate = (rawRoot: string, req: CreateRequest, gate?: () => Promise<CreateRequest>) => {
    const root = projectRoot(rawRoot);
    if (!req || !Object.hasOwn(CREATE_MODELS, req.kind)) throw new Error('kind must be image, logo, video, song, voice, document, site or slides.');
    const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : '';
    if (!prompt) throw new Error('Describe what to make.');
    if (prompt.length > 4000) throw new Error('Keep the prompt under 4,000 characters.');
    const model = pickModel(req.kind, req.model);
    if (req.voice !== undefined && !model.voices?.includes(req.voice)) throw new Error(`${model.label} has no voice "${String(req.voice).slice(0, 40)}".`);
    const voice = req.voice ?? model.voices?.[0];
    const frames = [req.start, req.end].filter((f): f is string => f !== undefined);
    const references = req.references ?? [];
    if (!Array.isArray(references) || references.length > 6) throw new Error('Use up to 6 references.');
    if (frames.length && references.length) throw new Error('Use start and end pictures, or references, not both.');
    if (frames.length && req.kind !== 'video') throw new Error('Only a video has start and end pictures.');
    if (references.length && !['image', 'logo', 'video'].includes(req.kind)) throw new Error('References work for photos, logos and videos.');
    if (frames.length && !model.frames) throw new Error(`${model.label} takes no start picture. Pick another model.`);
    if (req.end && model.frames !== 2) throw new Error(`${model.label} takes no end picture. Pick another model.`);
    if (references.length && req.kind === 'video' && !model.via && model.provider === 'higgsfield') throw new Error(`${model.label} takes no references. Pick another model.`);
    for (const f of [...frames, ...references]) pictureFile(root, f);
    const shot = readShot(req.shot);
    const motion = req.motion === undefined ? undefined : model.id === MOTION_MODEL ? readMotion(req.motion) : null;
    if (motion === null) throw new Error('That motion clip could not be read.');
    const aspects = req.kind === 'video' ? VIDEO_ASPECTS : req.kind === 'image' ? IMAGE_ASPECTS : null;
    const aspect = motion ? motion.aspect : req.kind === 'logo' ? '1:1' : aspects && req.aspect && aspects.has(req.aspect) ? req.aspect : aspects ? (req.kind === 'video' ? '16:9' : '1:1') : undefined;
    const item: CreateItem = {
      id: `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
      kind: req.kind, prompt, model: model.id, by: req.by === 'agent' ? 'agent' : 'you', status: 'running', createdAt: Date.now(),
      ...(req.by === 'agent' && req.conversationId ? { conversationId: req.conversationId } : {}),
      ...(aspect ? { aspect } : {}), ...(req.source ? { source: req.source } : {}),
      ...(req.start ? { start: req.start } : {}), ...(req.end ? { end: req.end } : {}), ...(references.length ? { references } : {}),
      ...(motion ? { motion, seconds: motionSeconds(motion) } : typeof req.seconds === 'number' && (req.kind === 'video' || req.kind === 'song') ? { seconds: req.seconds } : {}),
      ...(voice ? { voice } : {}),
      ...(req.drop ? { drop: req.drop } : {}),
      ...(shot ? { shot } : {}), ...(req.same ? { same: true } : {}),
    };
    putItem(root, item);
    const ctl = new AbortController();
    active.set(item.id, ctl);
    const ready: Promise<{ item: CreateItem; req: CreateRequest }> = gate
      ? gate().then((final) => {
        if (ctl.signal.aborted) throw new Error('Cancelled.');
        const patch = { prompt: final.prompt.slice(0, 4000), ...(final.drop ? { drop: final.drop } : {}), ...(final.references ? { references: final.references } : {}) };
        patchItem(root, item.id, patch);
        return { item: { ...item, ...patch }, req: final };
      })
      : Promise.resolve({ item, req });
    const done = ready.then((r) => run(root, r.item, r.req, ctl.signal)).then(
      (patch) => patchItem(root, item.id, ctl.signal.aborted ? { status: 'failed', error: 'Cancelled.' } : { ...patch, status: 'done' }),
      (err: unknown) => patchItem(root, item.id, { status: 'failed', error: ctl.signal.aborted ? 'Cancelled.' : err instanceof Error ? err.message : String(err) }),
    ).finally(() => active.delete(item.id));
    return { item, done };
  };

  /**
   * Studio Drop: one high-level prompt ("Launch a minimalist espresso brand called NOIR") becomes a coordinated pack.
   * 1. A fast Gemini call plans one shared brand DNA (palette, type, mood) and a prompt per role.
   * 2. All six cards are put on the board at once.
   * 3. Wave 1 (logo, both product shots, copy, jingle) runs in parallel; the teaser waits for the hero shot and
   *    is written from it. Every prompt carries the same DNA, so the pack reads as one identity.
   */
  const drop = (rawRoot: string, rawPrompt: unknown) => {
    const root = projectRoot(rawRoot);
    const prompt = typeof rawPrompt === 'string' ? rawPrompt.trim().slice(0, 2000) : '';
    if (!prompt) throw new Error('Describe the brand or launch.');
    const id = `drop-${Date.now().toString(36)}`;
    // Cards go on the board at once with a provisional plan; the real plan (Gemini, or Codex on the ChatGPT
    // plan) fills in their prompts and shared DNA before any generator starts.
    const draft = fallbackPlan(prompt);
    const google = opts.key?.('google') ?? null;
    const planned = planDrop(prompt, google, (text, cancel) => codexRun(creativeDir(root, 'create', '.jobs', `${id}-plan`), text, cancel))
      .catch(() => draft)
      .finally(() => rmSync(join(root, '.islx', 'creative', 'create', '.jobs', `${id}-plan`), { recursive: true, force: true }));
    const look = (dna: BrandDNA) => `Brand: ${dna.brand}. Visual identity: palette ${dna.palette.join(', ')}; ${dna.typography} typography; ${dna.mood}.`;
    const tag = (role: DropRole, dna: BrandDNA, parent?: DropRole): CreateDropTag => ({ id, role, dna, ...(parent ? { parent } : {}) });
    const start = (role: DropRole, kind: CreateKind, extra: Partial<CreateRequest>, parent?: DropRole, after?: (plan: DropPlan) => Promise<Partial<CreateRequest>>) =>
      generate(root, { kind, prompt: draft.prompts[role], by: 'you', drop: tag(role, draft.dna, parent), ...extra }, async () => {
        const plan = await planned;
        return { kind, by: 'you', ...extra, prompt: `${plan.prompts[role]} ${look(plan.dna)}`, drop: tag(role, plan.dna, parent), ...(after ? await after(plan) : {}) };
      });
    // Board is newest first, so start them in reverse to keep the pack in reading order.
    const copy = start('copy', 'document', {}, 'logo');
    const jingle = start('jingle', 'song', { seconds: 15 }, 'copy');
    const shot2 = start('shot2', 'image', { aspect: '4:5' }, 'logo');
    const shot1 = start('shot1', 'image', { aspect: '4:5' }, 'logo');
    const video = pickModel('video');
    // With a video key the teaser is generated from the hero shot's description (Higgsfield's image-to-video needs
    // a hosted image URL). Without one it is cut locally from the pack itself: both shots, the logo, the jingle.
    const teaser = start('teaser', 'video', { aspect: '16:9', seconds: 10 }, 'shot1', async (plan) => {
      const [s1, s2, lg, jg] = await Promise.all([shot1.done, shot2.done, logo.done, video.provider === 'codex' ? jingle.done : Promise.resolve(null)]);
      if (s1.status !== 'done' || !s1.path) throw new Error('The hero shot this teaser builds on failed; retry it.');
      if (video.provider !== 'codex') return { prompt: `${plan.prompts.teaser} Opening frame: ${plan.prompts.shot1} ${look(plan.dna)}` };
      return {
        compose: {
          images: [s1.path, ...(s2.status === 'done' && s2.path ? [s2.path] : [])],
          ...(lg.status === 'done' && lg.path ? { logo: lg.path } : {}),
          ...(jg?.status === 'done' && jg.path ? { audio: jg.path } : {}),
          title: plan.dna.tagline ?? plan.dna.brand, brand: plan.dna.brand, palette: plan.dna.palette,
        },
      };
    });
    const logo = start('logo', 'logo', {});
    return { id, dna: draft.dna, items: [logo.item, shot1.item, shot2.item, teaser.item, jingle.item, copy.item] };
  };

  /**
   * One idea becomes a film of still pictures. The film is a board item while it is planned, so it fails, cancels and
   * survives a restart like any other. Then each shot is a picture: shot 1 first, the others matched to it.
   */
  const storyboard = (rawRoot: string, ask: FilmRequest) => {
    const root = projectRoot(rawRoot);
    const idea = typeof ask?.idea === 'string' ? ask.idea.trim().slice(0, 2000) : '';
    if (!idea) throw new Error('Describe the idea for the film.');
    const seconds = FILM_SECONDS.find((s) => s === ask.seconds);
    if (!seconds) throw new Error('A film is 15, 30 or 60 seconds.');
    // By name: leaving it out would pick a paid generator whenever a key is saved.
    const pictures = pickModel('image', ask.model ?? 'codex-image').id;
    const aspect = ask.aspect && VIDEO_ASPECTS.has(ask.aspect) ? ask.aspect : '16:9';
    const references = ask.references ?? [];
    if (!Array.isArray(references) || references.length > 6) throw new Error('Use up to 6 references.');
    for (const f of references) pictureFile(root, f);
    const item: CreateItem = {
      id: `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, kind: 'video', prompt: idea, model: 'storyboard', by: 'you', status: 'running', createdAt: Date.now(),
      aspect, seconds, ...(references.length ? { references } : {}), film: { pictures, shots: [] },
    };
    putItem(root, item);
    const ctl = new AbortController();
    active.set(item.id, ctl);
    void askSignedInAgent(filmPrompt(idea, seconds), (answer) => readFilm(answer, seconds)).then(({ look, shots }) => {
      if (ctl.signal.aborted) throw new Error('Cancelled.');
      const jobs: ReturnType<typeof generate>[] = [];
      // Last shot first: My board shows the newest first, so it reads in film order.
      for (let n = shots.length - 1; n >= 0; n -= 1) {
        const shot: ShotPlan = { ...shots[n]!, film: item.id, look, aspect };
        const req: CreateRequest = { kind: 'image', prompt: shotPicture(shot), model: pictures, aspect, shot, by: 'you', ...(n ? { same: true } : references.length ? { references } : {}) };
        jobs[n] = generate(root, req, n ? async () => {
          await null; // shot 1 is started later in this same turn
          const first = await jobs[0]!.done;
          if (n > 3) await jobs[n - 3]!.done; // three at a time
          if (first.status !== 'done' || !first.path) throw new Error('Shot 1 was not drawn, so there is nothing to match. Retry shot 1 first.');
          return { ...req, references: [first.path] };
        } : undefined);
      }
      patchItem(root, item.id, { status: 'done', film: { pictures, shots: jobs.map((j) => j.item.id) } });
    }).catch((err: unknown) => patchItem(root, item.id, { status: 'failed', error: ctl.signal.aborted ? 'Cancelled.' : err instanceof Error ? err.message : String(err) }))
      .finally(() => active.delete(item.id));
    return item;
  };

  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    createStoryboard: (root, ask) => storyboard(root as string, ask as FilmRequest),
    createDrop: (root, prompt) => drop(root as string, prompt),
    createModels: () => CREATE_MODELS,
    /** What storyboard clips of these lengths cost, and the lengths the model will really make. They start from a picture, so they go through OpenRouter. */
    createClipPrice: async (id, lengths) => {
      const model = pickModel('video', String(id));
      const seconds = (Array.isArray(lengths) ? lengths : []).map(Number);
      if (model.provider === 'codex') return { total: 0, seconds };
      const spec = (await videoModels()).get(model.provider === 'openrouter' ? model.id : model.via ?? '');
      const offered = spec?.supported_durations?.filter((n) => n > 0) ?? [];
      const real = offered.length ? seconds.map((s) => nearest(s, offered)) : seconds;
      const each = real.map((s) => clipPrice(spec, s));
      return { total: each.includes(null) ? null : each.reduce<number>((sum, p) => sum + p!, 0), seconds: real };
    },
    createBoard: (root) => {
      const r = projectRoot(root);
      const items = readBoard(r);
      // A job that is not running in this process was cut off by a restart.
      if (items.some((i) => i.status === 'running' && !active.has(i.id))) {
        const fixed = items.map((i) => (i.status === 'running' && !active.has(i.id) ? { ...i, status: 'failed' as const, error: 'Interrupted when SkimpCode closed.' } : i));
        writeBoard(r, fixed);
        return fixed;
      }
      return items;
    },
    createGenerate: (root, req) => generate(root as string, { ...(req as CreateRequest), by: 'you' }).item,
    /** Puts a file the user made in an editor (e.g. a photo edit export) on the board. */
    createImport: (root, path, prompt) => {
      const r = projectRoot(root);
      const file = typeof path === 'string' ? resolve(r, path) : '';
      if (!file || !inside(r, file) || !existsSync(file) || KINDS[extname(file).toLowerCase()] !== 'image') throw new Error('Only images inside the project can be added.');
      const item: CreateItem = {
        id: `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, kind: 'image', prompt: String(prompt || 'Edited image').slice(0, 400),
        model: 'editor', by: 'you', status: 'done', createdAt: Date.now(), path: relative(r, file).split(sep).join('/'),
      };
      putItem(r, item);
      return item;
    },
    /** Stops a running job; its card turns into a failed "Cancelled." card the user can retry or delete. */
    createCancel: (root, id) => {
      const r = projectRoot(root);
      if (typeof id !== 'string') return false;
      const ctl = active.get(id);
      if (ctl && readBoard(r).some(i => i.id === id && i.status === 'running')) {
        ctl.abort();
        patchItem(r, id, { status: 'failed', error: 'Cancelled.' });
        return true;
      }
      const existing = readBoard(r).find((i) => i.id === id && i.status === 'running');
      if (!existing) return false;
      patchItem(r, id, { status: 'failed', error: 'Cancelled.' });
      return true;
    },
    /** Moves the item to .trash (file and entry) so the canvas can undo it; the oldest trash past MAX_TRASH is deleted. */
    createRemove: (root, id) => {
      const r = projectRoot(root);
      const items = readBoard(r);
      const gone = items.find((i) => i.id === id);
      if (!gone) return false;
      if (gone.status === 'running') {
        active.get(gone.id)?.abort();
      }
      const trashDir = creativeDir(r, 'create', '.trash');
      if (gone.path) {
        const file = owned(r, gone);
        if (inside(creativeDir(r, 'create'), file) && existsSync(file)) renameSync(file, join(trashDir, basename(file)));
      }
      const removed: CreateItem = gone.status === 'running' ? { ...gone, status: 'failed', error: 'Cancelled.' } : gone;
      const trash = [removed, ...readTrash(r).filter((i) => i.id !== id)];
      for (const old of trash.slice(MAX_TRASH)) if (old.path) rmSync(join(trashDir, basename(owned(r, old))), { recursive: true, force: true });
      writeSaved(trashFile(r), trash.slice(0, MAX_TRASH), PROJECT_FILE);
      writeBoard(r, items.filter((i) => i.id !== id));
      return true;
    },
    /** Undo of createRemove: puts the file and entry back where they were in the (newest-first) board. */
    createRestore: (root, id) => {
      const r = projectRoot(root);
      const trash = readTrash(r);
      const item = trash.find((i) => i.id === id);
      if (!item) return null;
      if (item.path) {
        const to = owned(r, item);
        const from = join(creativeDir(r, 'create', '.trash'), basename(to));
        if (inside(creativeDir(r, 'create'), to) && existsSync(from)) renameSync(from, to);
      }
      writeSaved(trashFile(r), trash.filter((i) => i.id !== id), PROJECT_FILE);
      const items = readBoard(r).filter((i) => i.id !== id);
      const at = items.findIndex((i) => i.createdAt < item.createdAt);
      items.splice(at < 0 ? items.length : at, 0, item);
      writeBoard(r, items);
      return item;
    },
    /** Opens a created site/file in the system browser or reveals it in Finder. */
    createOpen: async (root, id, action = 'open') => {
      const r = projectRoot(root);
      if (typeof id !== 'string') return false;
      const item = readBoard(r).find((i) => i.id === id);
      if (!item?.path) return false;
      const file = resolve(r, item.path);
      if (!inside(creativeDir(r, 'create'), file) || !existsSync(file)) return false;
      if (action === 'reveal') {
        shell.showItemInFolder(file);
        return true;
      }
      const err = await shell.openPath(file);
      if (err) throw new Error(err);
      return true;
    },
    creativeMedia: (root) => list(projectRoot(root)),
    creativeBrief: (root) => brief(projectRoot(root)),
    creativeLoadEdit: (root) => readSaved(join(projectRoot(root), '.islx', 'creative', 'edit.json'), 'video edit'),
    creativeSaveEdit: (root, edit) => {
      if (!edit || typeof edit !== 'object') throw new Error('Nothing to save.');
      if (JSON.stringify(edit, null, 2).length > 2_000_000) throw new Error('Edit is too large to save.');
      writeSaved(join(creativeDir(projectRoot(root)), 'edit.json'), edit, { mode: 0o644 });
      return true;
    },
    /** Changes to the film asked for in words. `picture`: a frame of each clip, as a data URL. Only an answer: the editor makes the changes. */
    creativeDirect: (root, ask, edit, picture) => {
      projectRoot(root);
      const text = typeof ask === 'string' ? ask.trim().slice(0, 2000) : '';
      if (!text) throw new Error('Say what to change.');
      const seen = typeof picture === 'string' && picture.length < 6_000_000 && /^data:image\/(jpeg|png);base64,[\w+/=]+$/.test(picture);
      return askSignedInAgent(directPrompt(text, readEdit(edit), seen), readChanges, 180_000, seen ? [picture] : []);
    },
    /** Saves a recording or export: folder is 'recordings' or 'exports'. Returns the project-relative path. */
    creativeSaveFile: (root, folder, name, bytes) => {
      if (folder !== 'recordings' && folder !== 'exports' && folder !== 'attachments') throw new Error('Unknown folder.');
      if (typeof name !== 'string' || !/^[\w.-]{1,80}$/.test(name) || !KINDS[extname(name).toLowerCase()]) throw new Error('Invalid file name.');
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_WRITE) throw new Error('Invalid recording.');
      const r = projectRoot(root);
      const file = join(creativeDir(r, folder), name);
      writeFileSync(file, bytes);
      return relative(r, file).split(sep).join('/');
    },
  };
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(`islx:${name}`);
    ipcMain.handle(`islx:${name}`, (_event, ...args) => handler(...args));
  }
  return { generate };
}
