/**
 * Canvas: the board where anything is made from a prompt (photos, logos,
 * videos, songs, résumés and other documents) with the photo tools beside it, and the video editor.
 *
 * Generation runs in the main process (electron/creative-studio.ts) with the user's own keys:
 * Google Nano Banana (images, logos, photo edits) and Gemini (documents), Grok (images, video, voice), Higgsfield (video),
 * ElevenLabs Music (songs), and OpenRouter (GPT Image, FLUX, Seedream, Veo, Runway, Lyria 4, ElevenLabs v4 voices, and any of the
 * above when only an OpenRouter key is saved).
 * Agents reach the same generators through the islx_create tool, so their results land on this board too.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, FolderOpen, Volume2, VolumeX } from 'lucide-react';
import { CreativeSurface } from './creative';
import type { MotionRecipe } from '../../../shared/motion';
import { CANVAS_ASKED, PROVIDER, VIDEO_ASPECTS, clipLengths as lengthsOf, takeCanvasAsk, usable } from './create-models';
import { CARD_W, CreateCanvas } from './create-canvas';
import { GenVeil } from './generating';
import { PhotoCanvas, PhotoTools, isEdited, usePhotos, type Photos } from './photo-editor';
import { LaunchKitView } from './launch-kit';
import { mediaUrl, islxDesktop, type CreateItem, type CreateKind, type CreateModel, type DropRole, type ProviderKeys } from './desktop';
import { CrewPage, SitePage } from './crew-page';
import { errText, type V4Ctx } from './model';
import { PROVIDER_LOGOS } from './provider-logos';
import { ComposerSelect, Icon } from './ui';

type Pick = 'auto' | CreateKind | 'drop';

const KINDS: readonly { readonly id: Pick; readonly label: string; readonly icon: string }[] = [
  { id: 'auto', label: 'Anything', icon: 'spark' },
  { id: 'image', label: 'Photo', icon: 'image' },
  { id: 'logo', label: 'Logo', icon: 'create' },
  { id: 'video', label: 'Video', icon: 'film' },
  { id: 'song', label: 'Song', icon: 'music' },
  { id: 'voice', label: 'Voice', icon: 'mic' },
  { id: 'document', label: 'Document', icon: 'file' },
  { id: 'site', label: 'Website', icon: 'commons' },
  { id: 'slides', label: 'Slides', icon: 'monitor' },
  { id: 'drop', label: 'Studio Drop', icon: 'layout' },
];
const IMAGE_ASPECTS = ['1:1', '4:5', '3:4', '16:9', '9:16', '3:2', '21:9'];
/** Audio cards: songs and voice-overs. */
const audible = (k: CreateKind) => k === 'song' || k === 'voice';
/** Who runs a Generate: SkimpCode calls the generator itself, or your Codex / Claude / Antigravity subscription runs it as an agent turn
 *  that calls islx_create (same generators and keys; the agent can plan, rewrite the prompt and chain steps). */
const RUNNERS = [
  { id: 'direct', label: 'Direct' },
  { id: 'codex', label: 'Codex agent' },
  { id: 'claude-code', label: 'Claude agent' },
  { id: 'gemini-cli', label: 'Antigravity agent' },
] as const;
type Runner = (typeof RUNNERS)[number]['id'];
interface PendingAgent { readonly id: string; readonly runner: Runner; readonly kind: CreateKind; readonly prompt: string; readonly startedAt: number; readonly conversationId?: string; readonly error?: string }
export const IDEAS: readonly { readonly icon: string; readonly label: string; readonly prompt: string }[] = [
  { icon: 'image', label: 'Studio product shot', prompt: 'Product photo of a matte black water bottle on wet slate, soft morning light' },
  { icon: 'create', label: 'Minimalist logo', prompt: 'Minimalist vector logo for a bike repair shop called Spoke & Chain' },
  { icon: 'film', label: 'Sunrise drone clip', prompt: 'Slow drone shot over a misty pine forest at golden sunrise' },
  { icon: 'music', label: 'Rainy lo-fi beat', prompt: '30 second lo-fi beat with soft rain and vinyl crackle' },
  { icon: 'mic', label: 'Podcast voice-over', prompt: 'Voice-over: Welcome back to Night Shift, the show about building things after dark. Grab a coffee — let\u2019s get into it.' },
  { icon: 'file', label: 'One-page résumé', prompt: 'One-page résumé for a senior product designer with 8 years of experience' },
];

/** A launch-sized ask ("Launch a minimalist espresso brand called NOIR") makes a whole Studio Drop in Anything mode. */
export function isDropPrompt(prompt: string): boolean {
  const p = prompt.toLowerCase();
  return /\b(launch|launching|brand kit|brand identity|rebrand|asset pack|launch kit|go[- ]to[- ]market)\b/.test(p) || /\bbrand\b.*\b(called|named)\b/.test(p);
}
/** Where each card of a drop sits in its cluster: logo top-left, product shots centre, teaser right, copy and jingle below. */
const DROP_SLOT: Readonly<Record<DropRole, { readonly col: number; readonly row: number; readonly label: string }>> = {
  logo: { col: 0, row: 0, label: 'Logo' },
  copy: { col: 0, row: 1, label: 'Brand copy' },
  shot1: { col: 1, row: 0, label: 'Hero shot' },
  shot2: { col: 1, row: 1, label: 'Product shot' },
  teaser: { col: 2, row: 0, label: 'Teaser' },
  jingle: { col: 2, row: 1, label: 'Jingle' },
};
/** Hero cursor / card glow colour per kind. */

/** "Anything" picks the kind from the words; the explicit chips override it. */
export function inferKind(prompt: string): CreateKind {
  const p = prompt.toLowerCase();
  if (/\b(slides?|slide deck|deck|presentation|keynote)\b/.test(p)) return 'slides';
  if (/\b(website|web site|landing page|homepage|home page|web ?page|portfolio site|site for)\b/.test(p)) return 'site';
  if (/\b(logo|logomark|wordmark|brand mark|app icon)\b/.test(p)) return 'logo';
  if (/\b(video|clip|film|footage|animation|animate|drone shot|trailer|b-roll|reel)\b/.test(p)) return 'video';
  if (/\b(voice[- ]?over|narrat(?:e|ion|or)|read (?:this|it) aloud|text[- ]to[- ]speech|tts)\b/.test(p)) return 'voice';
  if (/\b(song|beat|music|track|melody|jingle|soundtrack|instrumental|lyrics)\b/.test(p)) return 'song';
  if (/(?:^|[^\p{L}\p{N}_])(r[ée]sum[ée]|cv|cover letter|letter|document|one-pager|proposal|invoice|essay|report|newsletter|menu copy|contract)(?=$|[^\p{L}\p{N}_])/u.test(p)) return 'document';
  return 'image';
}

/** A website's page, with its folder left as one URL segment so the page's relative assets resolve beside it. */
const siteUrl = (root: string, rel: string) => `${mediaUrl(root, rel.replace(/\/[^/]*$/, ''))}/${rel.split('/').pop()}`;
/** A website the art director built (the older crew-built ones carry their crew plan in `build`). */
const directed = (i: CreateItem) => i.kind === 'site' && !i.build;
const visual = (k: CreateKind) => k === 'image' || k === 'logo';
/** Websites and decks are shown wide, at desktop proportions. */
const crew = (k: CreateKind) => k === 'site' || k === 'slides';
const CREW_W = CARD_W * 2 + 16;
function ProviderSvg({ id, label }: { readonly id: 'codex' | 'claude-code' | 'gemini-cli'; readonly label?: string }) {
  const logo = PROVIDER_LOGOS[id]!;
  return (
    <svg className="provider-mark" data-provider={id} viewBox="0 0 24 24" fill={logo.color} fillRule="evenodd" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {logo.paths.map((d) => <path key={d.slice(0, 24)} d={d} />)}
    </svg>
  );
}
/** Card height before it is measured: media at its aspect ratio plus the caption row. */
const estimateHeight = (i: CreateItem) => {
  if (crew(i.kind)) return Math.round(CREW_W * (900 / (directed(i) ? 1440 : 1280))) + 62;
  const [w, h] = audible(i.kind) ? [16, 10] : i.kind === 'document' ? [8.5, 11] : (i.aspect ?? '1:1').split(':').map(Number);
  return Math.round(CARD_W * ((h || 1) / (w || 1))) + 62;
};
/** "1920 / 1080" → "16:9". */
const reduce = (wh: string) => {
  const [w, h] = wh.split(' / ').map(Number) as [number, number];
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const d = g(w, h);
  return `${w / d}:${h / d}`;
};
/** Status-line noun and a typical run time per kind, for the generating veil. */
const GEN: Readonly<Record<CreateKind, { readonly noun: string; readonly ms: number }>> = {
  image: { noun: 'image', ms: 40_000 }, logo: { noun: 'logo', ms: 40_000 }, video: { noun: 'video', ms: 120_000 },
  song: { noun: 'song', ms: 60_000 }, voice: { noun: 'voice-over', ms: 15_000 }, document: { noun: 'document', ms: 30_000 },
  site: { noun: 'website', ms: 900_000 }, slides: { noun: 'deck', ms: 240_000 },
};
const stackKey = (i: CreateItem) => `${i.kind}\n${i.prompt.trim()}`;
const ratio = (a?: string) => {
  const [w, h] = (a ?? '1:1').split(':').map(Number);
  return w && h ? `${w} / ${h}` : '1 / 1';
};

type View = 'board' | 'video' | 'launch';
const VIEWS: readonly { readonly id: View; readonly label: string }[] = [
  { id: 'board', label: 'My board' }, { id: 'video', label: 'Video' }, { id: 'launch', label: 'Launch kit' },
];

export function CreatePage({ ctx }: { readonly ctx: V4Ctx }) {
  const desk = islxDesktop();
  const root = ctx.snap.project.repoPath && ctx.snap.project.repoPath !== '.' ? ctx.snap.project.repoPath : null;
  const [view, setView] = useState<View>(() => VIEWS.find((v) => v.id === localStorage.getItem('islx.create.view'))?.id ?? 'board');
  useEffect(() => { localStorage.setItem('islx.create.view', view); }, [view]);
  /** Saved pictures the next request takes its style from. */
  const [references, setReferences] = useState<readonly string[]>([]);
  const [editTarget, setEditTarget] = useState<CreateItem | null>(null);
  /** The example the video editor opens with. */
  const [motion, setMotion] = useState<MotionRecipe>();
  const [items, setItems] = useState<CreateItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [models, setModels] = useState<Record<CreateKind, readonly CreateModel[]> | null>(null);
  const [keys, setKeys] = useState<ProviderKeys | null>(null);
  const [prompt, setPrompt] = useState('');
  const [pick, setPick] = useState<Pick>('auto');
  const [aspect, setAspect] = useState('1:1');
  const [model, setModel] = useState<string>('');
  const [songLength, setSongLength] = useState(30);
  const [clipLength, setClipLength] = useState(10);
  const [voicePick, setVoicePick] = useState('');
  const [setupError, setSetupError] = useState('');
  const [boardError, setBoardError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [source, setSource] = useState<CreateItem | null>(null);
  const [runner, setRunner] = useState<Runner>(() => (localStorage.getItem('islx.create.runner') as Runner | null) ?? 'direct');
  useEffect(() => { localStorage.setItem('islx.create.runner', runner); }, [runner]);
  /** Agent runs that have not produced their card yet; each shows as a placeholder on the board. */
  const [pending, setPending] = useState<readonly PendingAgent[]>([]);
  /** New card id → card whose spot it takes (retry, or an agent result replacing its placeholder). */
  const [anchors, setAnchors] = useState<Readonly<Record<string, string>>>({});
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const take = () => {
      const said = takeCanvasAsk();
      if (!said) return;
      setSource(null); setReferences([]); setPick('video'); setPrompt(said); setView('board');
      setTimeout(() => promptRef.current?.focus(), 0);
    };
    take();
    window.addEventListener(CANVAS_ASKED, take);
    return () => window.removeEventListener(CANVAS_ASKED, take);
  }, []);

  const kind: CreateKind = pick === 'auto' || pick === 'drop' ? (source ? 'image' : inferKind(prompt)) : pick;
  // Studio Drop runs SkimpCode's own planner; an agent runner or an image being edited keeps the single-result path.
  // "A landing page for our launch" is a website, not a drop.
  const dropMode = !source && !references.length && runner === 'direct' && (pick === 'drop' || (pick === 'auto' && isDropPrompt(prompt) && !crew(inferKind(prompt))));
  const kindModels = models?.[kind] ?? [];
  // Default to the first model that can run: a paid one with its key, else the ChatGPT-plan engine.
  const engine = kindModels.find((m) => m.id === model) ?? kindModels.find((m) => usable(m, keys)) ?? kindModels[0];
  const styled = references.length > 0 && !dropMode && (visual(kind) || kind === 'video');
  const keyReady = engine ? usable(engine, keys) : false;
  const songLengths = engine?.id === 'islx-synth' ? [15, 30, 60, 120] : [15, 30, 60, 120, 180];
  const seconds = Math.min(songLength, songLengths.at(-1)!);
  const clipLengths = lengthsOf(engine?.id);
  const voice = engine?.voices?.includes(voicePick) ? voicePick : engine?.voices?.[0];
  const videoSeconds = Math.min(clipLength, clipLengths.at(-1)!);
  const blocked = keys?.zeroApiSpend || keys?.subscriptionsOnly;
  const explainKey = (m: CreateModel) => {
    ctx.toast(blocked ? 'Metered generators are disabled in Models & keys.' : `Add a ${PROVIDER[m.provider]} key${m.via ? ' or an OpenRouter key' : ''} first.`, 'error');
    ctx.openSettings('providers');
  };

  const refresh = useCallback(() => {
    if (!root || !desk?.createBoard) return;
    void desk.createBoard(root).then((list) => { setItems(list.filter((i) => !i.film)); setBoardError(''); setLoaded(true); }, (err) => { setBoardError(errText(err)); setLoaded(true); });
  }, [root, desk]);
  useEffect(() => { setLoaded(false); refresh(); }, [refresh]);
  const loadSetup = useCallback(() => {
    if (!desk?.createModels) return;
    setSetupError('');
    void Promise.all([desk.createModels(), desk.providerKeys()]).then(([catalog, saved]) => {
      setKeys(saved);
      setModels(catalog);
    }, (err) => setSetupError(errText(err)));
  }, [desk]);
  useEffect(loadSetup, [loadSetup]);
  // Poll while something runs (yours or an agent's), and slowly otherwise so agent work shows up.
  const running = items.some((i) => i.status === 'running') || pending.some((p) => !p.error);
  useEffect(() => {
    const t = setInterval(refresh, running ? 2500 : 8000);
    return () => clearInterval(t);
  }, [refresh, running]);
  useEffect(() => { setModel(''); }, [kind]);
  useEffect(() => { if (kind === 'video' && !VIDEO_ASPECTS.includes(aspect)) setAspect('16:9'); }, [kind, aspect]);
  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, Math.max(36, el.scrollHeight))}px`;
  }, [prompt]);

  // Only the originating conversation can satisfy an agent request, even for simultaneous jobs of the same kind.
  const arrived: Record<string, string> = {};
  for (const p of pending) {
    const result = p.conversationId && items.find(i => i.by === 'agent' && i.conversationId === p.conversationId);
    if (result) arrived[result.id] = p.id;
  }
  const done = Object.values(arrived);
  const livePending = pending.filter((p) => !done.includes(p.id));
  useEffect(() => {
    if (done.length === 0) return;
    setAnchors((x) => ({ ...x, ...arrived }));
    setPending((list) => list.filter((p) => !done.includes(p.id)));
  });

  // Variation stacks: results of the same prompt (and kind) share one card, newest on top, and the card cycles them.
  // The newest is the canvas node; when it changes (a new variation, or the top one deleted) the new top takes its spot.
  const pictures = useMemo(() => items.filter((i) => visual(i.kind) && i.status === 'done' && i.path), [items]);
  const stacks = useMemo(() => {
    const by = new Map<string, CreateItem[]>();
    for (const i of items) { const k = stackKey(i); by.set(k, [...(by.get(k) ?? []), i]); }
    return by;
  }, [items]);
  const shown = items.filter((i) => stacks.get(stackKey(i))![0] === i);
  /** Cards chosen on the board, and the variation each stack is turned to (when not the newest). */
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [faces, setFaces] = useState<Readonly<Record<string, string>>>({});
  const [focus, setFocus] = useState<{ readonly id: string } | null>(null);
  const stack = chosen.length === 1 ? stacks.get(stackKey(items.find((i) => i.id === chosen[0]) ?? ({ kind: 'image', prompt: '' } as CreateItem))) : undefined;
  const picture = stack && (stack.find((i) => i.id === faces[chosen[0]!]) ?? stack[0]!);
  const addCard = (i: CreateItem) => { setItems((list) => [i, ...list.filter((x) => x.id !== i.id)]); setFocus({ id: i.id }); };
  const photos = usePhotos({ ctx, root, current: picture && visual(picture.kind) && picture.status === 'done' && picture.path ? picture : null, onSaved: addCard });
  /** A card is known on the board by its newest variation. */
  const focusCard = (i: CreateItem) => setFocus({ id: (stacks.get(stackKey(i)) ?? [i])[0]!.id });
  const working = photos.tool !== null && photos.current !== null;
  useEffect(() => { if (working) focusCard(photos.current!); }, [working]);
  // A drop's lineage threads (parent → child).
  const links = shown.flatMap((i) => {
    const parent = i.drop?.parent ? shown.find((x) => x.drop?.id === i.drop!.id && x.drop.role === i.drop!.parent) : undefined;
    return parent ? [{ from: parent.id, to: i.id, live: i.status === 'running' || parent.status === 'running' }] : [];
  });
  const heads = useRef(new Map<string, string>());
  const stackAnchors = useRef<Record<string, string>>({});
  for (const i of shown) {
    const prev = heads.current.get(stackKey(i));
    if (prev && prev !== i.id) stackAnchors.current[i.id] = prev;
    heads.current.set(stackKey(i), i.id);
  }
  // One sound at a time: anything starting to play (or unmuted) pauses the other audible cards.
  useEffect(() => {
    const solo = (e: Event) => {
      const t = e.target;
      if (!(t instanceof HTMLMediaElement) || t.muted || t.paused) return;
      document.querySelectorAll<HTMLMediaElement>('.cx audio, .cx video').forEach((m) => { if (m !== t && !m.muted && !m.paused) m.pause(); });
    };
    document.addEventListener('play', solo, true);
    document.addEventListener('volumechange', solo, true);
    return () => { document.removeEventListener('play', solo, true); document.removeEventListener('volumechange', solo, true); };
  }, []);

  if (!desk?.createBoard) {
    return <div className="cr-empty"><Icon name="create" /><b>Canvas runs in the SkimpCode desktop app</b><span>Generators use your own keys from the Keychain, in the main process.</span></div>;
  }
  if (!root) {
    return <div className="cr-empty"><Icon name="folder" /><b>Open a project to start</b><span>What you make is saved in the project under .islx/creative/create.</span></div>;
  }

  const canSubmit = !submitting && !boardError && Boolean(keys && (dropMode ? desk.createDrop : engine && desk.createGenerate));
  const generate = async () => {
    if (!canSubmit) return;
    const text = prompt.trim();
    if (!text) { promptRef.current?.focus(); return; }
    if (dropMode) {
      setSubmitting(true);
      try {
        const drop = await desk.createDrop!(root, text);
        setPrompt('');
        setView('board');
        setItems((list) => [...drop.items, ...list.filter((x) => !drop.items.some((y) => y.id === x.id))]);
      } catch (err) { ctx.toast(errText(err), 'error'); } finally { setSubmitting(false); }
      return;
    }
    if (!keyReady && engine) return explainKey(engine);
    if (runner !== 'direct') {
      // Agent turn on the user's own subscription: a fresh Work thread whose only job is to call islx_create.
      const opts = [
        `kind: ${kind}`,
        engine ? `model: ${engine.id}` : '',
        kind === 'image' || kind === 'video' ? `aspect: ${aspect}` : '',
        kind === 'song' ? `seconds: ${seconds}` : kind === 'video' ? `seconds: ${videoSeconds}` : '',
        kind === 'voice' && voice ? `voice: ${voice}` : '',
        source?.path && visual(kind) ? `source: ${source.path}` : '',
        styled ? `references: ${JSON.stringify(references)}` : '',
      ].filter(Boolean).join(', ');
      const placeholder: PendingAgent = { id: `agent-${Date.now().toString(36)}`, runner, kind, prompt: text, startedAt: Date.now() };
      setPending((list) => [placeholder, ...list]);
      setView('board');
      setPrompt('');
      setSource(null);
      setReferences([]);
      // The turn runs in the background; the dock stays free for the next thing.
      void (async () => {
        try {
          const conversationId = await ctx.client.createConversation(`Create: ${text.slice(0, 48)}`, { providerId: runner, reasoningEffort: null });
          setPending((list) => list.map((x) => (x.id === placeholder.id ? { ...x, conversationId } : x)));
          const turn = await ctx.client.sendMessage({
            conversationId,
            prompt: `Make this with the islx_create tool (${opts}). You may sharpen the prompt for the generator, but make one result, not variations, and nothing else.\n\n${text}`,
          });
          if (turn?.error) throw new Error(turn.error);
          const board = await desk.createBoard!(root);
          setItems(board.filter((i) => !i.film));
          if (!board.some(i => i.conversationId === conversationId)) {
            throw new Error('No result on the board. Open the conversation to check the agent response.');
          }
        } catch (err) {
          setPending((list) => list.map((x) => (x.id === placeholder.id ? { ...x, error: errText(err) } : x)));
        }
      })();
      return;
    }
    setSubmitting(true);
    try {
      const item = await desk.createGenerate!(root, {
        kind, prompt: text, model: engine?.id,
        ...(kind === 'image' || kind === 'video' ? { aspect } : {}),
        ...(kind === 'song' ? { seconds } : kind === 'video' ? { seconds: videoSeconds } : {}),
        ...(kind === 'voice' && voice ? { voice } : {}),
        ...(source?.path && visual(kind) ? { source: source.path } : {}),
        ...(styled ? { references } : {}),
      });
      setView('board');
      setItems((list) => [item, ...list.filter((i) => i.id !== item.id)]);
      setPrompt('');
      setSource(null);
      setReferences([]);
    } catch (err) {
      ctx.toast(errText(err), 'error');
    } finally { setSubmitting(false); }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void generate(); }
  };
  const remix = (i: CreateItem) => { setPick(i.kind); setPrompt(i.prompt); setReferences(i.references ?? []); if (i.aspect) setAspect(i.aspect); promptRef.current?.focus(); };
  // Deletes go to the project's trash so the canvas can undo them (createRestore).
  const removeIds = async (all: readonly string[]) => {
    setPending((list) => list.filter((x) => !all.includes(x.id)));
    const ids = all.filter((id) => !id.startsWith('agent-'));
    try {
      for (const id of ids) await desk.createRemove!(root, id);
      setItems((list) => list.filter((x) => !ids.includes(x.id)));
    } catch (err) { ctx.toast(errText(err)); throw err; }
  };
  const restoreIds = async (all: readonly string[]) => {
    const ids = all.filter((id) => !id.startsWith('agent-'));
    if (ids.length === 0) return;
    if (!desk.createRestore) { ctx.toast('Undo of a delete needs the updated SkimpCode app.'); throw new Error('no restore'); }
    for (const id of ids) await desk.createRestore(root, id);
    refresh();
  };
  const editWithAi = (i: CreateItem) => { setSource(i); setReferences([]); setPick('image'); photos.setTool(null); setTimeout(() => promptRef.current?.focus(), 0); };
  const openEditor = (i: CreateItem) => {
    if (i.kind === 'video') { setMotion(undefined); setEditTarget(i); setView('video'); return; }
    focusCard(i);
    photos.setTool('adjust');
  };
  const cancel = async (i: CreateItem) => {
    try { await desk.createCancel?.(root, i.id); refresh(); } catch (err) { ctx.toast(errText(err)); }
  };
  /** Runs a failed (or cancelled) card again, optionally on another model; the new card takes the old one's spot. */
  const retry = async (i: CreateItem, model = i.model) => {
    const m = models?.[i.kind]?.find((x) => x.id === model);
    if (m && !usable(m, keys)) return explainKey(m);
    try {
      const next = await desk.createGenerate!(root, {
        kind: i.kind, prompt: i.prompt, model,
        ...(i.aspect ? { aspect: i.aspect } : {}), ...(i.seconds ? { seconds: i.seconds } : {}), ...(i.source ? { source: i.source } : {}),
        ...(i.start ? { start: i.start } : {}), ...(i.end ? { end: i.end } : {}), ...(i.references ? { references: i.references } : {}),
        ...(i.voice && m?.voices?.includes(i.voice) ? { voice: i.voice } : {}),
        ...(i.motion && model === i.model ? { motion: i.motion } : {}),
      });
      setAnchors((a) => ({ ...a, [next.id]: i.id }));
      await desk.createRemove!(root, i.id);
      setItems((list) => [next, ...list.filter((x) => x.id !== i.id && x.id !== next.id)]);
    } catch (err) { ctx.toast(errText(err)); }
  };
  const missing = (['openrouter', 'xai', 'google', 'higgsfield', 'elevenlabs'] as const).filter((p) => keys && !keys[p]?.configured);
  const activeProvider = ctx.snap.activeModelConfig.providerId;
  const heroProvider: 'codex' | 'claude-code' | 'gemini-cli' =
    runner !== 'direct' ? runner
      : activeProvider === 'codex' || activeProvider === 'gemini-cli' ? activeProvider
        : 'claude-code';
  const activeKindMeta = KINDS.find((k) => k.id === (dropMode ? 'drop' : pick === 'auto' && prompt.trim() ? kind : pick))!;

  return (
    <section className="cx" data-testid="create-page">
      <div className="cx-views seg" role="tablist" aria-label="Canvas">
        {VIEWS.map((v) => <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? 'active' : ''} onClick={() => { if (v.id !== view) { setEditTarget(null); setMotion(undefined); setFocus(null); setView(v.id); } }} data-testid={`canvas-${v.id}`}>{v.label}</button>)}
      </div>
      <div className="cx-corner">
        <button
          type="button"
          className="cx-key-btn"
          aria-label="Generator keys"
          title={blocked ? 'Metered generators are disabled' : !keys ? 'Generator settings' : missing.length ? `Generator keys (optional) — without ${missing.map((p) => PROVIDER[p]).join(', ')}, Create uses your ChatGPT plan through Codex` : 'Generator keys — all connected'}
          data-testid="create-keys-btn"
          onClick={() => ctx.openSettings('providers')}
        >
          <Icon name="key" />
        </button>
      </div>

      {view === 'video' ? (
        <div className="cx-editor"><div className="cx-video"><CreativeSurface ctx={ctx} only="video" initialVideo={editTarget?.kind === 'video' ? editTarget.path : undefined} initialMotion={motion} /></div></div>
      ) : view === 'launch' ? (
        <div className="cx-editor"><LaunchKitView key={root} ctx={ctx} root={root} pictures={items.filter((i) => i.kind === 'image' && i.status === 'done' && i.path).map((i) => i.path!)} onPicture={(said, shape) => { setSource(null); setReferences([]); setPick('image'); setAspect(shape); setPrompt(said); photos.setTool(null); setView('board'); setTimeout(() => promptRef.current?.focus(), 0); }} /></div>
      ) : (
        <>
          <CreateCanvas
            root={root}
            loaded={loaded}
            nodes={[
              ...livePending.map((p) => ({ id: p.id, estimate: estimateHeight({ kind: p.kind } as CreateItem) })),
              ...shown.map((i) => ({ id: i.id, estimate: estimateHeight(i), ...(crew(i.kind) ? { width: CREW_W } : {}), ...(i.drop ? { cluster: { group: i.drop.id, col: DROP_SLOT[i.drop.role].col, row: DROP_SLOT[i.drop.role].row } } : {}) })),
            ]}
            links={links}
            anchors={{ ...stackAnchors.current, ...anchors, ...arrived }}
            onRemove={removeIds}
            onRestore={restoreIds}
            onSelect={setChosen}
            focus={focus}
            empty={shown.length === 0 && livePending.length === 0 ? (
              <div className="cx-empty">
                <span className="assistant-avatar cx-hero-mark">
                  <ProviderSvg id={heroProvider} label={heroProvider === 'codex' ? 'Codex' : heroProvider === 'gemini-cli' ? 'Antigravity' : 'Claude'} />
                </span>
                <b>{items.length ? 'Nothing here yet' : 'What should we create?'}</b>
                <span>Agents can make things here too: ask one in Command to “make a logo” or “score a 30s track”.</span>
                <div className="cx-ideas">
                  {IDEAS.map((idea) => (
                    <button key={idea.label} type="button" title={idea.prompt} onClick={() => { setPick('auto'); setPrompt(idea.prompt); promptRef.current?.focus(); }}>
                      <Icon name={idea.icon} />
                      <span>{idea.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            render={(id, api) => {
              const p = livePending.find((x) => x.id === id);
              if (p) return <AgentCard job={p} onOpen={() => { if (p.conversationId) void ctx.client.switchConversation(p.conversationId); ctx.go('work'); }} onDismiss={api.remove} />;
              const i = shown.find((x) => x.id === id)!;
              return <Card root={root} variants={stacks.get(stackKey(i)) ?? [i]} models={models} keys={keys} onRemix={remix} onRemove={(x) => (x.id === i.id ? api.remove() : api.removeIds([x.id]))} onEdit={openEditor} onAiEdit={editWithAi} onOpenSite={(item, action) => {
                if (!item.path) return;
                const fullPath = `${root.replace(/\/$/, '')}/${item.path}`;
                const bridge = desk as { createOpen?: (r: string, id: string, act: 'open' | 'reveal') => Promise<boolean>; openPath?: (p: string) => Promise<unknown> };
                if (bridge.createOpen) void bridge.createOpen(root, item.id, action).catch((err) => ctx.toast(errText(err)));
                else if (action === 'open' && bridge.openPath) void bridge.openPath(fullPath).catch((err) => ctx.toast(errText(err)));
                else if (desk.jargonaut?.reveal) void desk.jargonaut.reveal(fullPath).catch((err) => ctx.toast(errText(err)));
                else void ctx.openFileIn(root, item.path);
              }} photos={photos} hand={api.hand} onFace={(face) => setFaces((f) => (f[i.id] === face ? f : { ...f, [i.id]: face }))} onCancel={cancel} onRetry={retry} onKeys={() => ctx.openSettings('providers')} />;
            }}
          />

          <PhotoTools photos={photos} pictures={pictures} onChoose={focusCard} onAiEdit={editWithAi} />

          <div className="cx-bar">
            {boardError || setupError ? (
              <div role="alert">Could not load Create. {boardError || setupError}{' '}
                <button type="button" className="btn small" onClick={() => { refresh(); loadSetup(); }}>Retry</button>
              </div>
            ) : null}
            {source ? (
              <div className="cx-source">
                <img src={mediaUrl(root, source.path!)} alt="" />
                <span>Editing image · describe the change</span>
                <button type="button" className="icon-btn" aria-label="Stop editing" onClick={() => setSource(null)}><Icon name="x" /></button>
              </div>
            ) : null}
            {references.length ? (
              <div className="cx-source" data-testid="create-references">
                {references.map((r) => <img key={r} src={mediaUrl(root, r)} alt="" />)}
                <span>{styled ? `In the style of ${references.length === 1 ? 'this picture' : 'these pictures'}` : 'Style pictures work for photos, logos and videos'}</span>
                <button type="button" className="icon-btn" aria-label="Clear style pictures" onClick={() => setReferences([])}><Icon name="x" /></button>
              </div>
            ) : null}
            <textarea
              ref={promptRef}
              value={prompt}
              disabled={submitting}
              rows={1}
              placeholder={source ? 'Describe the change' : 'Describe anything'}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={onKey}
              data-testid="create-prompt"
            />
            <div className="cx-opts">
              <ComposerSelect
                testId="create-runner-select"
                ariaLabel="Run with"
                title="Direct calls the generator. An agent uses your Codex, Claude or Antigravity subscription."
                value={runner}
                face={runner === 'direct' ? <span>Direct</span> : <span className="v4-csel-face"><ProviderSvg id={runner} /></span>}
                options={RUNNERS.map((r) => ({
                  id: r.id,
                  label: r.label,
                  lead: r.id === 'direct' ? <Icon name="bolt" /> : <ProviderSvg id={r.id} />,
                }))}
                onChange={(v) => { setRunner(v as Runner); if (v !== 'direct' && pick === 'drop') setPick('auto'); }}
              />
              <ComposerSelect
                testId="create-kind-select"
                ariaLabel="Make"
                title={dropMode && pick === 'auto' ? 'Auto-detected: Studio Drop (logo, 2 product shots, teaser, jingle, brand copy) · click to change' : pick === 'auto' && prompt.trim() ? `Auto-detected: ${activeKindMeta.label} · click to change` : 'Choose what to create'}
                value={pick}
                face={<span className={`cx-kind-face ${pick === 'auto' && prompt.trim() ? 'detected' : ''}`} data-testid="create-kind-face"><Icon name={activeKindMeta.icon} /><span>{activeKindMeta.label}</span></span>}
                options={KINDS.filter(k => k.id !== 'drop' || (runner === 'direct' && !source)).map((k) => ({ id: k.id, label: k.label, lead: <Icon name={k.icon} /> }))}
                onChange={(v) => { setPick(v as Pick); if (v !== 'auto' && !visual(v as CreateKind)) setSource(null); }}
              />
              {dropMode ? <span className="cx-model" data-testid="create-drop-plan">Logo · 2 shots · teaser · jingle · copy</span> : null}
              {dropMode ? null : kindModels.length > 1 ? (
                <ComposerSelect
                  testId="create-model-select"
                  ariaLabel="Model"
                  title={engine ? `Model · ${engine.label}` : 'Model'}
                  value={engine?.id ?? ''}
                  options={kindModels.map((m) => ({ id: m.id, label: m.label, detail: usable(m, keys) ? undefined : blocked ? 'Metered APIs off' : 'Key needed', short: m.label.replace(/^Higgsfield · /, '') }))}
                  onChange={setModel}
                />
              ) : engine ? <span className="cx-model">{engine.label}</span> : null}
              {!dropMode && (kind === 'image' || kind === 'video') ? (
                <ComposerSelect
                  testId="create-aspect-select"
                  ariaLabel="Aspect ratio"
                  title="Aspect ratio"
                  value={aspect}
                  options={(kind === 'video' ? VIDEO_ASPECTS : IMAGE_ASPECTS).map((a) => ({ id: a, label: a }))}
                  onChange={setAspect}
                />
              ) : null}
              {!dropMode && kind === 'song' ? (
                <ComposerSelect
                  testId="create-length-select"
                  ariaLabel="Length"
                  title="Track length"
                  value={String(seconds)}
                  options={songLengths.map((s) => ({ id: String(s), label: s < 60 ? `${s}s` : `${s / 60} min` }))}
                  onChange={(v) => setSongLength(Number(v))}
                />
              ) : null}
              {!dropMode && kind === 'voice' && engine?.voices?.length ? (
                <ComposerSelect
                  testId="create-voice-select"
                  ariaLabel="Voice"
                  title="Voice"
                  value={voice ?? ''}
                  options={engine.voices.map((v) => ({ id: v, label: v.replace(/:MAI-Voice-[\d.]+$/, '').replace(/^(\w)/, (c) => c.toUpperCase()) }))}
                  onChange={setVoicePick}
                />
              ) : null}
              {!dropMode && kind === 'video' ? (
                <ComposerSelect
                  testId="create-length-select"
                  ariaLabel="Length"
                  title="Clip length"
                  value={String(videoSeconds)}
                  options={clipLengths.map((s) => ({ id: String(s), label: `${s}s` }))}
                  onChange={(v) => setClipLength(Number(v))}
                />
              ) : null}
              <span className="grow" />
              <button
                type="button"
                className={`send ${prompt.trim() ? '' : 'idle'}`}
                disabled={!canSubmit || !prompt.trim()}
                aria-label="Generate"
                title="Generate (Enter)"
                onClick={() => void generate()}
                data-testid="create-generate"
              >
                <Icon name="arrowup" />
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

/** Elapsed seconds, ticking while `live`. */
function useElapsed(since: number, live: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  const s = Math.max(0, Math.round((now - since) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/** Placeholder for an agent turn on the user's subscription, until the agent's islx_create result lands. */
function AgentCard({ job, onOpen, onDismiss }: { readonly job: PendingAgent; readonly onOpen: () => void; readonly onDismiss: () => void }) {
  const elapsed = useElapsed(job.startedAt, !job.error);
  const who = RUNNERS.find((r) => r.id === job.runner)?.label ?? 'Agent';
  const style = { '--ar': audible(job.kind) ? '16 / 10' : job.kind === 'document' ? '8.5 / 11' : '1 / 1' } as CSSProperties;
  return (
    <article className={`cx-card ${job.error ? 'failed' : 'running'}`} data-kind={job.kind}>
      <div className="cx-media" style={style}>
        {job.error ? (
          <div className="cx-fail"><Icon name="warning" /><span>{who} · {job.error}</span></div>
        ) : (
          <div className="cx-run"><span className="cx-gen-bg" /><small>{elapsed}</small></div>
        )}
        {job.error ? null : <GenVeil running noun={GEN[job.kind].noun} startedAt={job.startedAt} estimateMs={GEN[job.kind].ms * 2} working={`${who} is working on it.`} />}
      </div>
      <div className="cx-meta">
        <p title={job.prompt}>{job.prompt}</p>
        <div className="cx-tags"><span className="cx-agent">{who}</span><span>{KINDS.find((k) => k.id === job.kind)?.label ?? job.kind}</span></div>
      </div>
      <div className="cx-state-actions">
        <button type="button" className="btn small" onClick={onOpen} disabled={!job.conversationId}>Open in Work</button>
        <button type="button" className="btn small ghost" onClick={onDismiss}>Dismiss</button>
      </div>
    </article>
  );
}

/** Video that plays muted on hover, with a scrub bar and a sound toggle instead of the native controls. */
function HoverVideo({ src, onSize }: { readonly src: string; readonly onSize: (w: number, h: number) => void }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [t, setT] = useState(0);
  const [muted, setMuted] = useState(true);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  const probing = useRef(false);
  // Release the decoder on unmount. Capture the element now: React 19 clears ref.current before this cleanup runs.
  useEffect(() => {
    const video = ref.current;
    return () => {
      if (!video) return;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, []);
  if (failed) return <div role="status">Preview unavailable. Download the video to play it locally.</div>;
  return (
    <div className="cx-vid" onPointerEnter={() => { if (!probing.current) void ref.current?.play().catch(() => undefined); }} onPointerLeave={() => ref.current?.pause()}>
      <video
        ref={ref} src={src} muted={muted} loop playsInline preload="metadata"
        onError={() => setFailed(true)}
        onLoadedMetadata={({ currentTarget: video }) => {
          onSize(video.videoWidth, video.videoHeight);
          if (video.duration === Infinity) {
            probing.current = true;
            video.currentTime = 1e7;
          }
        }}
        onDurationChange={({ currentTarget: video }) => {
          if (!Number.isFinite(video.duration) || video.duration <= 0) return;
          setDuration(video.duration);
          if (!probing.current) return;
          probing.current = false;
          video.currentTime = 0;
          if (video.parentElement?.matches(':hover')) void video.play().catch(() => undefined);
        }}
        onTimeUpdate={(e) => setT(duration ? Math.min(1, e.currentTarget.currentTime / duration) : 0)}
      />
      <input
        className="cx-scrub" type="range" min={0} max={1} step="any" value={t} disabled={!duration} aria-label="Scrub video"
        style={{ '--p': `${t * 100}%` } as CSSProperties}
        onChange={(e) => { const v = ref.current; const p = Number(e.target.value); setT(p); if (v && duration) v.currentTime = p * duration; }}
      />
      <button type="button" className="cx-mute" aria-label={muted ? 'Sound on' : 'Sound off'} title={muted ? 'Sound on' : 'Sound off'} onClick={() => setMuted((m) => !m)}>
        {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
      </button>
    </div>
  );
}

function Card({ root, variants, models, keys, photos, hand, onFace, onRemix, onRemove, onEdit, onAiEdit, onOpenSite, onCancel, onRetry, onKeys }: {
  readonly root: string; readonly variants: readonly CreateItem[]; readonly models: Record<CreateKind, readonly CreateModel[]> | null; readonly keys: ProviderKeys | null;
  readonly photos: Photos; readonly hand: boolean;
  /** The variation the card is turned to. */
  readonly onFace: (id: string) => void;
  readonly onRemix: (i: CreateItem) => void; readonly onRemove: (i: CreateItem) => void; readonly onEdit: (i: CreateItem) => void; readonly onAiEdit: (i: CreateItem) => void;
  readonly onOpenSite?: (i: CreateItem, action: 'open' | 'reveal') => void;
  readonly onCancel: (i: CreateItem) => void; readonly onRetry: (i: CreateItem, model?: string) => void; readonly onKeys: () => void;
}) {
  const [at, setAt] = useState(0);
  useEffect(() => { setAt(0); }, [variants.length]);
  const i = variants[Math.min(at, variants.length - 1)]!;
  useEffect(() => { onFace(i.id); }, [i.id]);
  const edited = isEdited(photos.edits[i.id]);
  /** Real media size once it loads; the requested aspect is only a guess (generators often return another). */
  const [nat, setNat] = useState<Readonly<Record<string, string>>>({});
  const natural = (w: number, h: number) => {
    if (!w || !h) return;
    const next = `${w} / ${h}`;
    setNat((n) => (n[i.id] === next ? n : { ...n, [i.id]: next }));
  };
  const [copied, setCopied] = useState(false);
  const pop = `cx-pop-${useId().replace(/:/g, '')}`;
  const elapsed = useElapsed(i.createdAt, i.status === 'running');
  const others = (models?.[i.kind] ?? []).filter((m) => m.id !== i.model);
  const needsKey = /key/i.test(i.error ?? '') && /add|missing|invalid|401|403/i.test(i.error ?? '');
  const label = models?.[i.kind]?.find((m) => m.id === i.model)?.label ?? (i.model === 'editor' ? 'Editor' : i.model);
  const style = { '--ar': audible(i.kind) ? '16 / 10' : i.kind === 'document' ? '8.5 / 11' : nat[i.id] ?? ratio(i.aspect) } as CSSProperties;
  const url = i.path ? mediaUrl(root, i.path) : '';
  const n = variants.length;
  const shape = nat[i.id] ? reduce(nat[i.id]!) : i.aspect;

  return (
    <article
      className={`cx-card ${i.status} ${n > 1 ? 'stacked' : ''}`}
      data-kind={i.kind}
    >
      {crew(i.kind) && i.status !== 'failed' ? (directed(i) ? <SitePage item={i} src={i.path ? siteUrl(root, i.path) : ''} width={CREW_W} /> : <CrewPage item={i} width={CREW_W} />) : (
      <div className="cx-media" style={style}>
        {n > 1 ? (
          <div className="cx-stack" aria-label="Variations">
            <button type="button" aria-label="Previous variation" onClick={() => setAt((a) => (a + 1) % n)}><ChevronLeft size={13} /></button>
            <span>{n - variants.indexOf(i)}/{n}</span>
            <button type="button" aria-label="Next variation" onClick={() => setAt((a) => (a - 1 + n) % n)}><ChevronRight size={13} /></button>
          </div>
        ) : null}
        {i.status === 'running' ? (
          <div className="cx-run"><span className="cx-gen-bg" /><small>{elapsed}</small></div>
        ) : i.status === 'failed' ? (
          <div className="cx-fail"><Icon name="warning" /><span>{i.error ?? 'Failed.'}</span></div>
        ) : visual(i.kind) ? (
          <>
            <img src={url} alt={i.prompt} loading="lazy" onLoad={(e) => natural(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />
            {edited || (photos.tool && photos.current?.id === i.id) ? <PhotoCanvas key={i.id} photos={photos} item={i} src={url} hand={hand} onSize={natural} /> : null}
          </>
        ) : i.kind === 'video' ? (
          <HoverVideo key={`media-${i.id}`} src={url} onSize={natural} />
        ) : audible(i.kind) ? (
          <div className="cx-song"><div className="cx-wave">{Array.from({ length: 28 }, (_, n) => <i key={n} style={{ height: `${20 + ((n * 37 + i.id.length * 11) % 70)}%` }} />)}</div><audio src={url} controls preload="none" /></div>
        ) : (
          <iframe className="cx-doc" title={i.prompt} sandbox="" srcDoc={i.html ?? ''} />
        )}
        {i.status === 'failed' ? null : <GenVeil key={`veil-${i.id}`} running={i.status === 'running'} noun={GEN[i.kind].noun} startedAt={i.createdAt} estimateMs={GEN[i.kind].ms} />}
      </div>
      )}
      <div className="cx-meta">
        <button type="button" className="cx-prompt" popoverTarget={pop} title="Show prompt">{i.prompt}</button>
        <div id={pop} popover="auto" className="cx-pop" onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onToggle={() => setCopied(false)}>
          <p>{i.prompt}</p>
          <small>{label} · {KINDS.find((k) => k.id === i.kind)?.label ?? i.kind}{shape ? ` · ${shape}` : ''} · {new Date(i.createdAt).toLocaleString()}</small>
          <div>
            <button type="button" className="btn small ghost" onClick={() => void navigator.clipboard.writeText(i.prompt).then(() => setCopied(true), () => undefined)}><Icon name={copied ? 'check' : 'copy'} />{copied ? 'Copied' : 'Copy'}</button>
            <button type="button" className="btn small" popoverTarget={pop} popoverTargetAction="hide" onClick={() => onRemix(i)}><Icon name="refresh" />Remix</button>
          </div>
        </div>
        <div className="cx-tags">
          <span>{label}</span>
          {edited ? <span className="cx-unsaved">Not saved</span> : null}
          {i.by === 'agent' ? <span className="cx-agent">Agent</span> : null}
          {i.site?.verdict ? (
            <span className={`cx-verdict ${i.site.verdict === 'SHIP' ? 'ship' : 'no-ship'}`} title={i.site.verdict === 'SHIP' ? `Met its ISL site contract: measured in a real browser at 1440, 768 and 390 px, and scored ${i.site.jury?.overall.toFixed(1)} by an independent Awwwards-style jury.` : (i.site.violations ?? []).join('\n')}>
              {i.site.verdict === 'SHIP' ? 'SHIP' : `NO_SHIP · ${i.site.violations?.length ?? 0}`}{i.site.jury ? ` · ${i.site.jury.overall.toFixed(1)}` : ''}
            </span>
          ) : null}
          {i.drop ? (
            <span className="cx-drop" title={`${i.drop.dna.brand} · ${i.drop.dna.typography} · ${i.drop.dna.mood}`}>
              {i.drop.dna.palette.slice(0, 3).map((c) => <i key={c} style={{ background: c }} />)}
              {DROP_SLOT[i.drop.role].label}
            </span>
          ) : null}
          {shape ? <span>{shape}</span> : null}
        </div>
      </div>
      {/* State actions sit in the card, always visible: a running job can be stopped, a failed one retried. */}
      {i.status === 'running' ? (
        <div className="cx-state-actions"><button type="button" className="btn small ghost" onClick={() => onCancel(i)}>Cancel</button></div>
      ) : i.status === 'failed' ? (
        <div className="cx-state-actions">
          {needsKey ? <button type="button" className="btn small" onClick={onKeys}><Icon name="key" />Add key</button> : <button type="button" className="btn small" onClick={() => onRetry(i)}><Icon name="refresh" />Retry</button>}
          {others.length ? (
            <select className="cx-switch" value="" aria-label="Retry with another model" onChange={(e) => { if (e.target.value) onRetry(i, e.target.value); }}>
              <option value="">Switch model…</option>
              {others.map((m) => <option key={m.id} value={m.id} disabled={!usable(m, keys)}>{m.label}{usable(m, keys) ? '' : ' (no key)'}</option>)}
            </select>
          ) : null}
        </div>
      ) : null}
      <div className="cx-actions">
        {i.status === 'done' && (visual(i.kind) || i.kind === 'video') ? <button type="button" title={visual(i.kind) ? 'Edit photo' : 'Open in editor'} aria-label={visual(i.kind) ? 'Edit photo' : 'Open in editor'} onClick={() => onEdit(i)}><Icon name="sliders" /></button> : null}
        {i.status === 'done' && visual(i.kind) ? <button type="button" title="Edit with AI" aria-label="Edit with AI" onClick={() => onAiEdit(i)}><Icon name="spark" /></button> : null}
        {i.status !== 'running' ? <button type="button" title={i.status === 'failed' ? 'Try again' : 'Remix prompt'} aria-label="Remix" onClick={() => onRemix(i)}><Icon name="refresh" /></button> : null}
        {i.status === 'done' && i.path && directed(i) ? (
          <>
            <button type="button" title="Open in browser" aria-label="Open in browser" onClick={() => onOpenSite?.(i, 'open')}><ExternalLink size={14} /></button>
            <button type="button" title="Reveal files" aria-label="Reveal files" onClick={() => onOpenSite?.(i, 'reveal')}><FolderOpen size={14} /></button>
          </>
        ) : null}
        {i.status === 'done' && i.path && !directed(i) ? <a href={url} download={i.path.split('/').pop()} title="Download" aria-label="Download"><Icon name="download" /></a> : null}
        {i.status !== 'running' ? <button type="button" title="Delete" aria-label="Delete" onClick={() => onRemove(i)}><Icon name="trash" /></button> : null}
      </div>
    </article>
  );
}
