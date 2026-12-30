/* Composer extras: Ultracode, the OpenRouter model picker and the dictation mic. */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { blobToWav16k } from './audio-wav';
import { Icon, showComposerMenu, useDismiss, useListNav } from './ui';
import {
  formatOpenRouterProvider,
  formatPrice,
  islxDesktop,
  openRouterProviderRank,
  readPrefs,
  shortModelName,
  useOpenRouterCatalog,
  type OpenRouterModel,
} from './desktop';

export function UltraCodeButton({ providerId, active, working, pending, onToggle }: {
  readonly providerId: string;
  readonly active: boolean;
  readonly working: boolean;
  readonly pending: boolean;
  readonly onToggle: () => void;
}) {
  const mode = providerId === 'claude-code' ? 'Claude Code workflows' : 'Codex ultra reasoning';
  return (
    <button
      type="button"
      className={`ultracode-toggle${active ? ' active' : ''}`}
      data-provider={providerId}
      data-working={active && working || undefined}
      data-testid="ultracode-toggle"
      title={`Ultracode ${active ? 'on' : 'off'} · ${mode}. Uses more of your plan.`}
      aria-label="Ultracode"
      aria-description={`${mode}. Uses more of your plan.`}
      aria-pressed={active}
      aria-busy={pending}
      disabled={pending}
      onClick={onToggle}
    >
      <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m3 10 7-6 7 6" />
        <path d="m3 16 7-6 7 6" />
      </svg>
      <span>Ultra</span>
    </button>
  );
}

/* ---------------- OpenRouter model picker ---------------- */

const isAlpha = (id: string) => /^stealth\/[\w.-]+-alpha(?::free)?$/i.test(id);

export function OpenRouterModelPicker({
  modelId,
  onPick,
  providerFilter,
  onProviderFilterChange,
  onOpen,
}: {
  readonly modelId: string;
  readonly onPick: (id: string) => void;
  readonly providerFilter?: string | null;
  readonly onOpen?: () => void;
  readonly onProviderFilterChange?: (provider: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [freeOnly, setFreeOnly] = useState(false);
  const [alphaOnly, setAlphaOnly] = useState(false);
  const [internalProvider, setInternalProvider] = useState<string | null>(null);
  const [pendingAlpha, setPendingAlpha] = useState<string | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const deferredQuery = useDeferredValue(query);
  const { models, error, reload } = useOpenRouterCatalog(open);
  const current = models?.find((m) => m.id === modelId);

  const controlled = providerFilter !== undefined;
  const activeProviderFilter = (controlled ? providerFilter : internalProvider) || '';
  const setProviderFilter = (next: string | null) => {
    if (!controlled) setInternalProvider(next);
    onProviderFilterChange?.(next);
  };

  useDismiss(open, anchor, () => {
    setOpen(false);
    setPendingAlpha(null);
  });

  const allProviders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of models ?? []) {
      counts.set(m.provider, (counts.get(m.provider) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => openRouterProviderRank(a[0]) - openRouterProviderRank(b[0]) || a[0].localeCompare(b[0]))
      .map(([id, count]) => ({ id, count }));
  }, [models]);

  const groups = useMemo(() => {
    if (!open) return [];
    const q = deferredQuery.trim().toLowerCase();
    const hits = (models ?? []).filter(
      (m) =>
        (!activeProviderFilter || m.provider === activeProviderFilter) &&
        (!freeOnly || m.free) &&
        (!alphaOnly || isAlpha(m.id)) &&
        (!q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || formatOpenRouterProvider(m.provider).toLowerCase().includes(q)),
    );
    if (alphaOnly) return [{ provider: 'stealth', list: hits.sort((a, b) => (b.created ?? 0) - (a.created ?? 0)) }];
    const by = new Map<string, OpenRouterModel[]>();
    for (const m of hits) {
      let bucket = by.get(m.provider);
      if (!bucket) {
        bucket = [];
        by.set(m.provider, bucket);
      }
      bucket.push(m);
    }
    return [...by.entries()]
      .sort((a, b) => openRouterProviderRank(a[0]) - openRouterProviderRank(b[0]) || a[0].localeCompare(b[0]))
      .map(([provider, list]) => ({ provider, list: list.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [open, models, deferredQuery, freeOnly, activeProviderFilter, alphaOnly]);
  const flatModels = useMemo(() => groups.flatMap((g) => g.list), [groups]);
  const total = flatModels.length;

  const commitPick = useCallback((id: string) => {
    setPendingAlpha(null);
    onPick(id);
    setOpen(false);
    setQuery('');
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, [onPick]);

  const pick = useCallback((id: string) => {
    if (isAlpha(id)) {
      setPendingAlpha(id);
      return;
    }
    commitPick(id);
  }, [commitPick]);

  const listNav = useListNav({
    count: flatModels.length,
    open,
    onSelect: (i) => {
      const m = flatModels[i];
      if (m) pick(m.id);
    },
    onClose: () => {
      setOpen(false);
      setPendingAlpha(null);
      requestAnimationFrame(() => triggerRef.current?.focus());
    },
  });

  return (
    <div className="v4-pop-anchor v4-csel" ref={anchor}>
      <button
        ref={triggerRef}
        type="button"
        className="v4-model-btn"
        data-testid="openrouter-model-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`OpenRouter model: ${modelId}`}
        onClick={() => { if (!open) onOpen?.(); setOpen(v => !v); }}
      >
        <span>{shortModelName(current, modelId)}</span>
        <Icon name="down" />
      </button>
      {open ? (
        <div ref={showComposerMenu} className="v4-pop v4-models" role="dialog" aria-label="Choose an OpenRouter model">
          <div className="v4-models-head">
            <label className="search-input">
              <Icon name="search" />
              <input
                autoFocus
                data-testid="openrouter-model-search"
                placeholder="Search models or providers"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={listNav.onKeyDown}
              />
            </label>
            <div className="v4-models-controls">
              <select
                className="v4-or-provider-select"
                data-testid="openrouter-provider-filter"
                aria-label="Filter by OpenRouter provider"
                value={activeProviderFilter}
                onChange={(e) => setProviderFilter(e.target.value || null)}
              >
                <option value="">All providers ({allProviders.length})</option>
                {allProviders.map((p) => (
                  <option key={p.id} value={p.id}>
                    {formatOpenRouterProvider(p.id)} ({p.count})
                  </option>
                ))}
              </select>
              <div className="seg" role="group" aria-label="Filter">
                <button type="button" className={!freeOnly && !alphaOnly ? 'active' : ''} onClick={() => { setFreeOnly(false); setAlphaOnly(false); }}>
                  All
                </button>
                <button type="button" className={freeOnly ? 'active' : ''} onClick={() => { setFreeOnly(true); setAlphaOnly(false); }}>
                  Free
                </button>
                <button type="button" aria-pressed={alphaOnly} className={alphaOnly ? 'active' : ''} onClick={() => {
                  setAlphaOnly(true); setFreeOnly(false); setProviderFilter(null); setQuery(''); reload();
                }}>Alpha</button>
              </div>
            </div>
          </div>
          {pendingAlpha ? (
            <div className="v4-alpha-confirm" role="alert">
              <p>Use this OpenRouter Alpha model? Anonymous providers may retain prompts or train on them. Exclude sensitive code and data.</p>
              <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                <button type="button" className="btn small" onClick={() => setPendingAlpha(null)}>Cancel</button>
                <button type="button" className="btn small primary" onClick={() => commitPick(pendingAlpha)}>Use Alpha</button>
              </div>
            </div>
          ) : null}
          <div className="v4-models-list" role="listbox" aria-label="OpenRouter models">
            {!models ? (
              <div className="v4-rail-empty">Loading the OpenRouter catalog…</div>
            ) : total === 0 ? (
              <div className="v4-rail-empty">{alphaOnly && !query ? 'No Alpha models in the current catalog.' : `No model matches “${query || formatOpenRouterProvider(activeProviderFilter)}”.`}</div>
            ) : (() => {
              let flatIdx = 0;
              return groups.map((g) => (
                <div key={g.provider}>
                  <div className="v4-pop-label">
                    {alphaOnly ? 'Alpha · newest first' : formatOpenRouterProvider(g.provider)} <span className="dim">· {g.list.length}</span>
                  </div>
                  {g.list.map((m) => {
                    const idx = flatIdx++;
                    return (
                      <button
                        key={m.id}
                        ref={listNav.setItemRef(idx)}
                        type="button"
                        role="option"
                        aria-selected={m.id === modelId}
                        data-testid="openrouter-model-option"
                        data-model-id={m.id}
                        className={`v4-model-row ${m.id === modelId ? 'active' : ''}${idx === listNav.active ? ' highlighted' : ''}`}
                        onMouseMove={() => listNav.setActive(idx)}
                        onClick={() => pick(m.id)}
                      >
                        <span className="stretch">
                          <b>{shortModelName(m, m.id)}</b>
                          <small className="mono">{m.id}</small>
                        </span>
                        <span className="v4-model-meta">
                          <span className={m.free ? 'free' : ''}>{formatPrice(m)}</span>
                          {m.context ? <small>{m.context >= 1000 ? `${Math.round(m.context / 1000)}k ctx` : `${m.context} ctx`}</small> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ));
            })()}
          </div>
          {models ? (
            <div className="v4-models-foot">
              {models.length} models from {allProviders.length} providers · prices per million input tokens
              {error ? (
                <>
                  {' · '}
                  <button type="button" className="v4-link" onClick={reload}>
                    Retry live sync
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- Dictation mic ---------------- */

type MicState = 'idle' | 'starting' | 'recording' | 'transcribing';
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
const MAX_TAKE_MS = 5 * 60_000;

/**
 * Press to dictate, press again to stop. In the desktop app the take is recorded locally and
 * transcribed on this Mac via free local Whisper / Moonshine (or OpenAI / Groq if selected in
 * Settings › Voice); in the browser preview the browser's speech recognition is used. Nothing is sent until you send it.
 */
export function MicButton({
  onText,
  onError,
  onNeedsKey,
}: {
  readonly onText: (text: string) => void;
  readonly onError: (message: string) => void;
  readonly onNeedsKey: () => void;
}) {
  const [state, setState] = useState<MicState>('idle');
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const cancelled = useRef(false);
  const timer = useRef<number | null>(null);
  const desk = islxDesktop();
  const SpeechCtor = (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike; SpeechRecognition?: new () => SpeechRecognitionLike })
    .SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;
  const available = Boolean(desk) || Boolean(SpeechCtor);

  const stopTimer = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
  };

  // Unmounting mid-take abandons it: half a sentence never lands in the box.
  useEffect(
    () => () => {
      cancelled.current = true;
      stopTimer();
      recorder.current?.state === 'recording' && recorder.current.stop();
      recognition.current?.stop();
    },
    [],
  );

  const startTimer = () => {
    const began = Date.now();
    setSeconds(0);
    timer.current = window.setInterval(() => {
      const elapsed = Date.now() - began;
      setSeconds(Math.floor(elapsed / 1000));
      if (elapsed >= MAX_TAKE_MS) stop();
    }, 250);
  };

  const startDesktop = async () => {
    const access = await desk!.voiceMicAccess().catch(() => 'granted');
    if (access === 'denied' || access === 'restricted') {
      setState('idle');
      onError('Microphone access is off for SkimpCode. Turn it on in System Settings › Privacy & Security › Microphone.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      setState('idle');
      onError(`Could not open the microphone: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      stopTimer();
      if (cancelled.current) {
        cancelled.current = false;
        setState('idle');
        return;
      }
      setState('transcribing');
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      const prefs = readPrefs();
      try {
        const encoded = await blobToWav16k(blob);
        const res = await desk!.voiceTranscribe(encoded.bytes, encoded.mime, prefs.voiceLanguage, prefs.voiceEngine);
        if (res.ok) {
          if (res.text) onText(res.text);
          else onError('Heard nothing to transcribe.');
        } else if (res.needsKey) {
          onNeedsKey();
        } else {
          onError(res.reason);
        }
      } catch (err) {
        onError(`Dictation failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setState('idle');
      }
    };
    recorder.current = rec;
    rec.start(1000);
    setState('recording');
    startTimer();
  };

  const startBrowser = () => {
    const rec = new SpeechCtor!();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = readPrefs().voiceLanguage || navigator.language || 'en-US';
    rec.onresult = (e) => {
      let text = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) if (e.results[i]!.isFinal) text += e.results[i]![0]!.transcript;
      if (text.trim() && !cancelled.current) onText(text.trim());
    };
    rec.onerror = (e) => e.error !== 'aborted' && onError(`Speech recognition stopped: ${e.error}`);
    rec.onend = () => {
      stopTimer();
      setState('idle');
    };
    recognition.current = rec;
    rec.start();
    setState('recording');
    startTimer();
  };

  const start = () => {
    cancelled.current = false;
    setState('starting');
    if (desk) void startDesktop();
    else startBrowser();
  };

  function stop() {
    if (recorder.current?.state === 'recording') recorder.current.stop();
    recognition.current?.stop();
  }

  const cancel = () => {
    cancelled.current = true;
    stop();
  };

  const recording = state === 'recording';
  const busy = state === 'starting' || state === 'transcribing';
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    if (!recording) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording]);
  const label = !available
    ? 'Voice needs the desktop app or a browser with speech recognition'
    : recording
      ? 'Stop dictating (Esc cancels)'
      : state === 'transcribing'
        ? 'Transcribing…'
        : 'Dictate instead of typing';

  return (
    <span className="v4-mic-wrap">
      {recording ? (
        <span className="v4-mic-time" role="timer">
          <i />
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
      ) : state === 'transcribing' ? (
        <span className="v4-mic-time">Transcribing…</span>
      ) : null}
      <button
        type="button"
        className={`icon-btn v4-mic ${recording ? 'recording' : ''}`}
        data-testid="mic-btn"
        aria-label={label}
        aria-pressed={recording}
        title={label}
        disabled={!available || busy}
        onClick={() => (recording ? stop() : start())}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && recording) {
            e.preventDefault();
            cancel();
          }
        }}
      >
        <Icon name={recording ? 'stopsq' : 'mic'} />
      </button>
    </span>
  );
}

/** Plan mode: the agent researches read-only and answers with a plan you approve before it builds. */
export function PlanModeButton({ active, onToggle }: { readonly active: boolean; readonly onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`plan-toggle${active ? ' active' : ''}`}
      data-testid="plan-toggle"
      title={active ? 'Plan mode on: the agent plans read-only, then waits for your approval' : 'Plan mode off'}
      aria-label="Plan mode"
      aria-pressed={active}
      onClick={onToggle}
    >
      <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 5h9M7 10h9M7 15h9" />
        <path d="M3.5 5h.01M3.5 10h.01M3.5 15h.01" />
      </svg>
      <span>Plan</span>
    </button>
  );
}
