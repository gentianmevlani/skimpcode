/**
 * The one prompt Morf answers: a question morphs the matching widget, a change goes utterance -> extractWrite -> WriteAuthorizer
 * (Volition, fail closed) -> createLocalWriter -> receipt. Lifted out of MorfWorkspace unchanged so the desktop canvas's top card
 * and the workspace share it; there is no second write path. Must run inside a StoreProvider.
 */
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MorphOutcome } from '../../../../packages/contracts/src/index';

import type { HubBridge } from '../../shared/hub-api';
import { coreFiveCatalog } from '../data/core-five';
import type { EntityWriteSchema } from '../data/entity-schema';
import { createLocalWriter, WriteDeniedError, type WriteAuthorizer, type WriteDelta } from '../data/local-writer';
import { bridgeAuthorizer } from '../data/bridge-authorizer';
import { correctionCents, extractWrite, type ExtractResult, type FieldExtractor } from '../data/write-extract';
import { STORE_FAILED, useLocalStore, useRefreshStore, useStoreRevision, useStoreStatus } from '../data/StoreProvider';
import { answerFor, askBusiness, bridgeAnswerChooser, type AnswerChooser, type Insight } from '../answers/ask';
import { readEntities } from '../answers/data';
import type { AnswerKind } from '../answers/kinds';
import { keepWrite } from '../answers/sample/kept-writes';
import { sampleOf, setSampleBusiness } from '../answers/sample/mode';
import { looksLikeQuestion, planForPick, sampleCommand, sampleNamed, understand, type EntityRef } from '../answers/understand';
import { resolveGrammar } from '../../../../packages/morph/src/index.js';
import { resolveMorphAsk, type MorphAskOptions } from '../live/library';
import { integrationsBridge } from '../settings/integrations/client';
import { isWriteRequest } from '../../../../packages/morph/src/index.js';
import type { FeedId, FeedRange } from '../../shared/integration-feeds';
import { askedHomeWidget, feedRangeFor, TOOL_ANSWERS } from './answer-match';
import { feedWidgetId } from './home-widget-ids';
import { needsWorkingOut, WORKING, workItOut, type Think, type Worked, type WorkDeps } from '../answers/work-it-out';
import { machineTimeZone } from '../../shared/views-api';
import { addToWeek } from '../living/business/personal/request';
import { creditsBetween, creditsSpentNow } from '../credits/use-credits';
import { business, type Business } from '../plumbline/business-context';
import { BUSINESS_STORE_REQUIRED, businessStoreLease } from '../data/native-finance-scope';

export interface Receipt {
  id: string;
  entity: string;
  summary: string;
  amountField?: string;
}

export interface PendingWrite {
  delta: WriteDelta;
  summary: string;
}

export type PromptResult =
  /** Morf turns into an answer about the business (src/answers). */
  | { kind: 'insight'; insight: Insight }
  /** The words could fit more than one answer, or none: offer the choice instead of guessing. */
  | { kind: 'choose'; question: string; suggestions: readonly AnswerKind[]; unknown: boolean }
  /** The sample business was switched on or off. */
  | { kind: 'sample'; on: boolean }
  | { kind: 'answer'; utterance: string; outcome: MorphOutcome }
  /** One of the owner's desktop widgets answers this: a tool they named, or the connected tool that holds the number. */
  | { kind: 'home'; utterance: string; widgetId: string; range?: FeedRange }
  | { kind: 'receipt'; receipt: Receipt }
  | { kind: 'confirm'; pending: PendingWrite }
  /** Morf worked out a question his ready-made answers could not take (answers/work-it-out.ts). */
  | { kind: 'worked'; worked: Worked }
  /** `addAi`: Morf's AI is used up for the month, so the card offers the packs that add more. */
  | { kind: 'error'; message: string; addAi?: true };

export interface MorfPromptOptions {
  /** SkimpCode: show every change and wait for "Yes, do it", however sure the reading is. */
  confirmEveryWrite?: boolean;
  /** Reserved for the caller's surface (voice lives in the card); the prompt itself does not read it. */
  hub?: HubBridge;
  /** Volition authorizer for writes. Defaults to the kernel in main; with neither, writes are denied (fail closed). */
  authorizer?: WriteAuthorizer;
  extractor?: FieldExtractor;
  chooser?: MorphAskOptions['chooser'];
  /** Model fallback for business questions the words leave unsure (picks among answer kinds only). Defaults to main's. */
  answerChooser?: AnswerChooser;
  now?: () => Date;
  /** Whether a tool is connected. Defaults to the integrations bridge. */
  connected?: (tool: FeedId) => Promise<boolean>;
  /**
   * Morf works out what his answers cannot take: the model turn (main's `morph:think`). Absent, or returning null (no
   * bridge), the older cards stand: "I can't answer that one yet", "I didn't catch what to change".
   */
  think?: () => Think | null;
  /** The owner's Mac apps for working it out (Calendar, Reminders, Mail, Notes). */
  mac?: () => WorkDeps['mac'];
}

/** A status read that fails means the store answers instead: a tool never blocks a question. */
async function toolConnected(tool: FeedId): Promise<boolean> {
  try {
    const overview = await integrationsBridge()?.overview();
    return overview?.integrations.some((i) => i.id === tool && i.status !== 'disconnected') ?? false;
  } catch {
    return false;
  }
}

/** The write allowlist, read lazily from the store plan (keeps PGlite and the plan out of the first paint). */
let schemaCache: Map<string, EntityWriteSchema> | null = null;
async function writeSchema(): Promise<Map<string, EntityWriteSchema>> {
  if (!schemaCache) {
    const { entitySchemaFromPlan, loadBundledPlan } = await import('../data/store-plan');
    schemaCache = entitySchemaFromPlan(await loadBundledPlan());
  }
  return schemaCache;
}

function deltaSummary(delta: WriteDelta): string {
  const label = Object.entries(delta.values)
    .filter(([k]) => !['start_date', 'finish_date', 'percent_complete', 'period_end_date', 'status', 'organization_id'].includes(k))
    .map(([, v]) => String(v))
    .join(' · ');
  const verb = delta.op === 'insert' ? 'Add' : 'Update';
  return `${verb} ${delta.entity}${label ? ` — ${label}` : ''}`;
}

const STILL_OPENING = 'Your data is still opening. Try that again in a moment.';
const NOT_CAUGHT = "I didn't catch what to change. Try “add a customer Rivera Residence” or “add an estimate Panel upgrade $4,200”.";

const mainAnswerChooser = bridgeAnswerChooser();

export function useMorfPrompt(opts: MorfPromptOptions = {}): {
  submit(text: string): Promise<PromptResult>;
  /** The owner picked one of the offered answers for a question. */
  pick(kind: AnswerKind, question: string): Promise<PromptResult>;
  confirm(pending: PendingWrite): Promise<PromptResult>;
  /** Forget the receipt on screen: a later "no, it was $X" is no longer a correction to it. */
  clearReceipt(): void;
  busy: boolean;
  /** While Morf works something out: the one line saying what he is doing. */
  working: string | null;
  lastReceipt: Receipt | null;
} {
  const { authorizer, extractor, chooser, answerChooser = mainAnswerChooser, now, connected = toolConnected, think, mac, confirmEveryWrite } = opts;
  const originalStore = useLocalStore();
  const source = useSyncExternalStore(business.subscribe, business.get, business.get);
  const lease = useMemo(() => businessStoreLease(originalStore, source), [originalStore, source]);
  const store = lease.store;
  const revision = useStoreRevision();
  // The business's names, read once per store and per write, so "how's Riverside?" knows Riverside.
  const names = useRef<{ store: unknown; revision: number; entities: Promise<EntityRef[]> } | null>(null);
  const entities = useCallback((): Promise<EntityRef[]> => {
    if (!store) return Promise.resolve([]);
    if (names.current?.store !== store || names.current.revision !== revision) {
      names.current = { store, revision, entities: readEntities(store).catch(() => []) };
    }
    return names.current.entities;
  }, [store, revision]);
  const storeFailed = useStoreStatus() === 'error';
  const refresh = useRefreshStore();
  const [busy, setBusy] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<Receipt | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  // The receipt a correction targets must be read at call time, not from a stale render.
  const receiptRef = useRef<Receipt | null>(null);
  const receiptSource = useRef<Business | null>(null);
  const pendingSources = useRef(new WeakMap<PendingWrite, Business>());
  const inFlight = useRef(false);

  const setReceipt = useCallback((r: Receipt | null) => {
    receiptSource.current = r ? source : null;
    receiptRef.current = r;
    setLastReceipt(r);
  }, [source]);

  const applyWrite = useCallback(
    async (delta: WriteDelta): Promise<PromptResult> => {
      if (!store) return { kind: 'error', message: storeFailed ? STORE_FAILED : STILL_OPENING };
      try {
        lease.assertCurrent();
        const schema = await writeSchema();
        lease.assertCurrent();
        // Default to the real, owner-scoped Volition kernel in main; an injected authorizer wins (tests, hosted).
        const permit = authorizer ?? bridgeAuthorizer();
        const write = createLocalWriter(store, schema, async (delta, context) => {
          lease.assertCurrent(); const verdict = await permit(delta, context); lease.assertCurrent(); return verdict;
        });
        // In a sample the store is rebuilt on every open: the write is kept beside it and put back then (kept-writes.ts).
        const sample = originalStore ? sampleOf(originalStore) : null;
        const requestId = sample ? globalThis.crypto.randomUUID() : undefined;
        const { id } = await write(delta, requestId ? { requestId } : undefined);
        lease.assertCurrent();
        if (sample && requestId) keepWrite(sample, { delta, requestId });
        const amountField = Object.keys(delta.values).find((k) => ['bid_amount', 'amount_due', 'amount'].includes(k));
        const receipt: Receipt = { id, entity: delta.entity, summary: deltaSummary(delta), amountField };
        setReceipt(receipt);
        refresh();
        return { kind: 'receipt', receipt };
      } catch (e) {
        return { kind: 'error', message: e instanceof WriteDeniedError ? `Not changed: ${e.message}` : `Couldn't save that: ${(e as Error).message}` };
      }
    },
    [store, originalStore, lease, storeFailed, authorizer, refresh, setReceipt],
  );

  /** The card the words gave stands unless Morf can work the question out (null: go on down the older paths). */
  const workOut = useCallback(
    async <T extends PromptResult | null>(said: string, otherwise: T): Promise<PromptResult | T> => {
      const model = think?.() ?? null;
      if (!model || !store) return otherwise;
      setWorking(WORKING);
      try {
        // Reminders Morf works out land on the owner's week in Morf, the same list "remind me…" fills.
        const week = (item: { readonly title: string; readonly day: string | null }) => {
          if (!originalStore || business.get() !== source) return false;
          // The personal week is not account SQL; keep its original demo marker and scope.
          return addToWeek(originalStore, { ...item, kind: 'reminder' });
        };
        // On Morf with AI, what this answer took of the month's credits, for the usage bar under it (src/credits).
        const before = await creditsSpentNow();
        const out = await workItOut(said, { think: model, store, mac: mac?.() ?? null, now, timeZone: machineTimeZone(), onStep: setWorking, week });
        if (out.kind === 'worked') {
          const credits = creditsBetween(before, await creditsSpentNow());
          return { kind: 'worked', worked: credits ? { ...out.worked, credits } : out.worked };
        }
        // Morf's own AI is used up for the month (or the plan stopped): where there was no other answer, say so in
        // the gateway's words, which say where to add more, instead of "I can't answer that one yet".
        if (out.code && otherwise !== null) return { kind: 'error', message: out.reason, ...(out.code === 'AI_LIMIT_CHAT' ? { addAi: true as const } : {}) };
        return otherwise;
      } catch {
        return otherwise;
      } finally {
        setWorking(null);
      }
    },
    [think, mac, store, originalStore, source, now],
  );

  const guarded = useCallback(async (work: () => Promise<PromptResult>): Promise<PromptResult> => {
    if (inFlight.current) return { kind: 'error', message: 'SkimpCode is still working on the last one.' };
    inFlight.current = true;
    setBusy(true);
    const original = business.get();
    try {
      const result = await work();
      if (result.kind !== 'sample' && business.get() !== original) return { kind: 'error', message: 'Business changed while SkimpCode was working. Ask again for the current business.' };
      return result;
    } catch (error) {
      return { kind: 'error', message: error instanceof Error ? error.message : 'SkimpCode could not finish that operation.' };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  const submit = useCallback(
    (utterance: string): Promise<PromptResult> =>
      guarded(async () => {
        const said = utterance.trim();
        if (!said) return { kind: 'error', message: 'Type or say something to ask SkimpCode.' };
        const receipt = receiptSource.current === source ? receiptRef.current : null;

        // A correction to the receipt on screen is always a write.
        const correcting = receipt && correctionCents(said) != null;
        const sample = correcting ? null : sampleCommand(said);
        if (sample) {
          setSampleBusiness(sample === 'on' ? sampleNamed(said) ?? 'plumbline' : null);
          return { kind: 'sample', on: sample === 'on' };
        }
        // "What do I need to pay this week?" is a question, though "pay" is a word for a change.
        if (correcting || (isWriteRequest(said) && !looksLikeQuestion(said))) {
          // Mac reminders, events and notes can still use workOut; no account extraction or SQL may run.
          if (!lease.current()) return workOut(said, { kind: 'error', message: !originalStore ? storeFailed ? STORE_FAILED : STILL_OPENING : BUSINESS_STORE_REQUIRED });
          const schema = await writeSchema();
          const result: ExtractResult = await extractWrite(said, schema, {
            extract: extractor,
            now: now?.(),
            correctionTarget: receipt ? { entity: receipt.entity, id: receipt.id, amountField: receipt.amountField } : undefined,
          });
          if (!result.ok) {
            if (result.reason === 'financial_review') return { kind: 'error', message: 'Open Invoices to review original work, issue a document, or record and allocate actual funds with their evidence.' };
            // Reminders, events and notes can still use the existing work-out path.
            return workOut(said, { kind: 'error', message: NOT_CAUGHT });
          }
          lease.assertCurrent();
          if (confirmEveryWrite || result.confidence < 0.85) {
            const pending = { delta: result.delta, summary: deltaSummary(result.delta) };
            pendingSources.current.set(pending, source);
            return { kind: 'confirm', pending };
          }
          return applyWrite(result.delta);
        }

        setReceipt(null);
        const named = askedHomeWidget(said);
        if (named) return { kind: 'home', utterance: said, widgetId: named };

        // A question about the business: Morf turns into the answer, read from the store.
        let unknown = false;
        // Asked while the store is still opening (or will not open): a core widget waits and fills in (the path below);
        // a question only the new answers know is told so, never "I can't do that".
        if (!store && !resolveGrammar(said, coreFiveCatalog).ok && understand(said, { now: now?.() ?? new Date() }).ok) {
          return { kind: 'error', message: storeFailed ? STORE_FAILED : STILL_OPENING };
        }
        // Asked for what no ready-made card does (a reminder, why, the least, per hour): Morf works it out first.
        if (store && needsWorkingOut(said)) {
          const worked = await workOut(said, null);
          if (worked) return worked;
        }
        if (store) {
          try {
            const asked = await askBusiness(store, said, { now: now?.(), entities: await entities(), chooser: answerChooser });
            if (asked.kind === 'insight') {
              // Money from a connected payment tool is the truth when the store has no billing of its own.
              const tool = asked.insight.plan.kind === 'sales' && asked.insight.empty && await connected('stripe');
              if (!tool) return { kind: 'insight', insight: asked.insight };
            } else if (asked.kind === 'choose' && !asked.unknown && asked.suggestions.length >= 2) {
              return { kind: 'choose', question: said, suggestions: asked.suggestions, unknown: false };
            } else if (asked.kind === 'choose') {
              // Nothing these answers take: the older path below may still know it (a core widget); else Morf offers starters.
              unknown = true;
            }
          } catch (e) {
            return { kind: 'error', message: `Couldn't read that: ${(e as Error).message}` };
          }
        }

        // A question morphs the matching widget. A connected tool's number replaces the store's (design: "Tool numbers").
        const outcome = await resolveMorphAsk(said, { catalog: coreFiveCatalog, chooser, now: now?.() });
        const tool = outcome.ok ? TOOL_ANSWERS[outcome.plan.widgetId] : undefined;
        if (outcome.ok && tool && await connected(tool)) return { kind: 'home', utterance: said, widgetId: feedWidgetId(tool), range: feedRangeFor(outcome.plan.params.range) };
        if (!outcome.ok && unknown) return workOut(said, { kind: 'choose', question: said, suggestions: [], unknown: true });
        return { kind: 'answer', utterance: said, outcome };
      }),
    [guarded, source, lease, extractor, now, chooser, answerChooser, connected, applyWrite, setReceipt, store, originalStore, storeFailed, entities, workOut, confirmEveryWrite],
  );

  const confirm = useCallback((pending: PendingWrite): Promise<PromptResult> => guarded(async () => {
    if (pendingSources.current.get(pending) !== source || business.get() !== source) return { kind: 'error', message: 'Business changed. Ask for this change again in the current business.' };
    return applyWrite(pending.delta);
  }), [guarded, source, applyWrite]);

  const pick = useCallback(
    (kind: AnswerKind, question: string): Promise<PromptResult> =>
      guarded(async () => {
        if (!store) return { kind: 'error', message: storeFailed ? STORE_FAILED : STILL_OPENING };
        const at = now?.() ?? new Date();
        // The name in the question stays with the answer picked, when that answer takes one.
        return { kind: 'insight', insight: await answerFor(store, question, planForPick(kind, question, { now: at, entities: await entities() }), 'pick', at) };
      }),
    [guarded, store, storeFailed, now, entities],
  );
  const clearReceipt = useCallback(() => setReceipt(null), [setReceipt]);

  return { submit, pick, confirm, clearReceipt, busy, working, lastReceipt: receiptSource.current === source ? lastReceipt : null };
}
