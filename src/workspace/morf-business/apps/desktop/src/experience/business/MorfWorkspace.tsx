/** Shared business records, instant kit views, and retained tools in one account-bound workspace. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  HOME_GRID_CSS,
  HomeGrid,
  WidgetFrame,
  WidgetView,
  useViewResult,
  type ViewFetcher,
  type WidgetSpec,
} from '../../../../../packages/widgets/src/index';
import type { MorphOutcome } from '../../../../../packages/contracts/src/index';

import type { AuthState, HubBridge } from '../../../shared/hub-api';
import { MicButton } from '../../components/MicButton';
import { useVoiceAsk } from './use-voice-ask';
import {
  StoreProvider,
  useLocalStore,
  useStoreRevision,
  useStoreStatus,
  useViewFetcher,
  useRefreshStore,
} from '../../data/StoreProvider';
import { CORE_FIVE_LAYOUT, CORE_SECTION_LABEL, CORE_SECTION_WIDGET, coreFiveCatalog, type CoreSection } from '../../data/core-five';
import type { FieldExtractor } from '../../data/write-extract';
import type { WriteAuthorizer } from '../../data/local-writer';
import { morphPick, type MorphAskOptions } from '../../live/library';
import type { LocalStore } from '../../data/local-store';
import { useMorfPrompt, type PendingWrite, type PromptResult } from '../../desktop-canvas/use-morf-prompt';
import { bridgeAuthorizer } from '../../data/bridge-authorizer';
import { createExtrasTool, type ExtraItem, type ExtrasState } from '../../data/extras-tool';
import { withCommercialPo, withSchedulingDeposit } from '../../data/extras-rules';
import { ExtrasToolView, type ExtrasRun, type RulePreview } from './ExtrasToolView';
import { currentViewsBridge } from './view-bridge';
import type { ExtrasPlanAnswer, ExtrasPlanRequest } from '../../../shared/extras-agent';
import type { JobsPlanAnswer, JobsPlanRequest } from '../../../shared/jobs-agent';
import { JobsWorkspace } from './JobsWorkspace';
import { NativeInvoicesWorkspace } from './NativeInvoicesWorkspace';
import { NativeMoneyWorkspace } from './NativeMoneyWorkspace';
import { createNativeInvoiceRuntime } from '../../data/native-invoice-runtime';
import { resolveFinancialWorkspaceIntent, type FinancialWorkspaceIntent } from '../../data/financial-workspace-intent';
import { createBusinessRecovery } from '../../data/business-backup';
import { BusinessDataView } from './BusinessDataView';
import { createBusinessImport } from '../../data/business-import';
import { AwakeBusinessRoutines, RetainedBusinessTools } from './RetainedBusinessTools';
import type { InventoryPlanAnswer, InventoryPlanRequest } from '../../../shared/inventory-agent';
import { businessAgentContextFits } from '../../../shared/business-agent-context';
import { formatUsdCents } from '../../data/money-format';
import { financeScopeAuthorizer, nativeFinanceContextCurrent, useNativeFinanceScope } from '../../data/native-finance-scope';
import { currentBusinessHost, loadBusinesses, setHost } from '../../business/businesses';
import { business } from '../../plumbline/business-context';
import { NativeFinanceBoundary } from './NativeFinanceBoundary';
import type { TextInvoiceReview } from '../../data/text-invoice-review';
import { AdaptiveOsWorkspace } from './AdaptiveOsWorkspace';
import { useAppAccess } from '../../hooks/useAppAccess';
import './morf-workspace.css';

const SECTIONS: readonly CoreSection[] = ['overview', 'schedule', 'customers', 'estimates', 'invoices', 'money'];

/** One part of this workspace. In SkimpCode the page's own rail picks it, so this workspace's rail is not drawn. */
export type RailItem = CoreSection | 'os' | 'extras' | 'jobs' | 'inventory' | 'routines' | 'data';

export interface MorfWorkspaceProps {
  bridge: HubBridge;
  /** Volition authorizer for writes. Defaults to the kernel in main; with neither, writes are denied (fail closed). */
  authorizer?: WriteAuthorizer;
  /** Hosted fast-model field extractor for writes the grammar can't place. */
  extractor?: FieldExtractor;
  /** Model chooser for ambiguous reads; absent = grammar-only (free, offline). */
  chooser?: MorphAskOptions['chooser'];
  now?: Date;
  /** Opens the local store; defaults to the real PGlite store (injectable for tests). */
  openStore?: () => Promise<LocalStore>;
  /** Account-aware opener; production uses the account's persistent IndexedDB database. */
  openAccountStore?: (account: string) => Promise<LocalStore>;
  /** Selected-agent interpreter; production asks main over its guarded bridge. */
  extrasPlanner?: (ask: ExtrasPlanRequest) => Promise<ExtrasPlanAnswer>;
  jobsPlanner?: (ask: JobsPlanRequest) => Promise<JobsPlanAnswer>;
  inventoryPlanner?: (ask: InventoryPlanRequest) => Promise<InventoryPlanAnswer>;
  /** In SkimpCode: the part showing. Absent shows everything behind its own rail, as in Morf. */
  item?: RailItem;
  /** In SkimpCode: finished work found in texts, to review in Invoices. */
  textReview?: TextInvoiceReview;
}

export function MorfWorkspace(props: MorfWorkspaceProps) {
  return props.openStore ? <WorkspaceStore {...props} openStore={props.openStore} /> : <AccountWorkspace {...props} />;
}

const openOwnStore = async (account: string) => (await import('../../data/store-plan')).openBusinessStore(account);

function AccountWorkspace(props: MorfWorkspaceProps) {
  const [session, setSession] = useState<{ bridge: HubBridge; auth: AuthState | null; error?: string } | null>(null);
  useEffect(() => {
    let live = true;
    let changed = false;
    const off = props.bridge.onAuthChanged((auth) => { changed = true; if (live) setSession({ bridge: props.bridge, auth }); });
    void props.bridge.getAuthState().then((auth) => {
      if (live && !changed) setSession({ bridge: props.bridge, auth });
    }, () => {
      if (live && !changed) setSession({ bridge: props.bridge, auth: null, error: 'Your account could not be checked. Try opening SkimpCode again.' });
    });
    return () => { live = false; off(); };
  }, [props.bridge]);
  const auth = session?.bridge === props.bridge ? session.auth : null;
  const account = auth?.status === 'signed-in' ? auth.user?.id : null;
  const opener = props.openAccountStore ?? openOwnStore;
  const openStore = useMemo(() => account ? () => opener(account) : undefined, [account, opener]);
  if (!account || !openStore) return <p className="morf__notice" role={session?.error ? 'alert' : 'status'}>{session?.error ?? (auth?.status === 'locked' ? 'Unlock SkimpCode to open your business data.' : auth?.status === 'signed-out' ? 'Sign in to open your business data.' : 'Opening your workspace…')}</p>;
  return <WorkspaceStore key={account} {...props} openStore={openStore} account={account} />;
}

/** The account value enters only from the verified AuthState above, never from a caller-supplied scope. */
export function AccountBusinessBinding({ account, children }: { account: string; children: ReactNode }) {
  const store = useLocalStore();
  const status = useStoreStatus();
  const [bound, setBound] = useState<{ account: string; store: LocalStore } | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  useLayoutEffect(() => {
    if (!store) return;
    setFailed(false);
    let live = true;
    const scope = `account:${account}`;
    setBound(null);
    // Reset the old host before the existing registry initializes its active source.
    void setHost({ store: null, scope, demo: false });
    loadBusinesses();
    void setHost({ store, scope, demo: false }).then(() => {
      const host = currentBusinessHost();
      if (live && host.store === store && host.scope === scope && !host.demo) setBound({ account, store });
    }, () => { if (live) setFailed(true); });
    return () => {
      live = false;
      const host = currentBusinessHost();
      if (host.store === store && host.scope === scope) void setHost({ store: null, scope: '', demo: false });
    };
  }, [account, store, tries]);
  if (failed) return <><p className="morf__notice" role="alert">SkimpCode could not open your workspace just now.</p><button type="button" className="morf__btn" onClick={() => setTries((n) => n + 1)}>Try again</button></>;
  if (status === 'error') return <p className="morf__notice" role="alert">Couldn't open your business data on this Mac.</p>;
  return bound?.account === account && bound.store === store ? children : <p className="morf__notice" role="status">Opening your workspace…</p>;
}

function WorkspaceStore(props: MorfWorkspaceProps & { openStore: () => Promise<LocalStore>; account?: string }) {
  return (
    <StoreProvider open={props.openStore}>
      <style>{HOME_GRID_CSS}</style>
      {props.account ? <AccountBusinessBinding account={props.account}><Workspace {...props} /></AccountBusinessBinding> : <Workspace {...props} />}
    </StoreProvider>
  );
}

export function Workspace({ bridge, authorizer: suppliedAuthorizer, extractor, chooser, now, extrasPlanner, jobsPlanner, inventoryPlanner, item, textReview }: MorfWorkspaceProps) {
  const reduced = useReducedMotion();
  const { access: appAccess } = useAppAccess(bridge);
  const status = useStoreStatus();
  const accountFetcher = useViewFetcher();
  const revision = useStoreRevision();
  const refreshStore = useRefreshStore();
  const store = useLocalStore();
  const activeBusiness = useSyncExternalStore(business.subscribe, business.get, business.get);
  const financeScope = useNativeFinanceScope(store);
  const mapped = financeScope.nativeAllowed;
  const fetcher = useMemo<ViewFetcher | null>(() => accountFetcher ? async request => {
    const current = () => store !== null && mapped && nativeFinanceContextCurrent(store, activeBusiness);
    if (!current()) throw new Error('Account-backed records are not bound to this business. Use its scoped local tools and invoice ledger.');
    const result = await accountFetcher(request);
    if (!current()) throw new Error('Business changed while records were being read. Open the current business again.');
    return result;
  } : null, [accountFetcher, store, mapped, activeBusiness]);
  const authorizer = useMemo(() => store ? financeScopeAuthorizer(store, suppliedAuthorizer ?? bridgeAuthorizer()) : suppliedAuthorizer, [store, activeBusiness, suppliedAuthorizer]);
  const extrasTool = useMemo(() => store && mapped ? createExtrasTool(store, authorizer ?? bridgeAuthorizer()) : null, [store, mapped, authorizer]);
  const recovery = useMemo(() => store && mapped ? createBusinessRecovery(store, authorizer ?? bridgeAuthorizer()) : null, [store, mapped, authorizer]);
  const importer = useMemo(() => store && mapped ? createBusinessImport(store, authorizer ?? bridgeAuthorizer()) : null, [store, mapped, authorizer]);
  const invoiceRuntime = useMemo(() => store && mapped ? createNativeInvoiceRuntime(store, authorizer ?? bridgeAuthorizer(), now ? { now: () => now } : {}) : null, [store, mapped, authorizer, now]);
  const [dataOpen, setDataOpen] = useState(false);
  const [osOpen, setOsOpen] = useState(false);
  const [businessTool, setBusinessTool] = useState<'inventory' | 'routines' | null>(null);
  const [inventoryCommand, setInventoryCommand] = useState<{ id: string; text: string } | null>(null);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [jobsCommand, setJobsCommand] = useState<{ id: string; text: string } | null>(null);
  const [jobsView, setJobsView] = useState<'all' | 'leads' | 'followups'>('all');
  const [moneyCommand, setMoneyCommand] = useState<({ id: string } & FinancialWorkspaceIntent) | null>(null);
  const [extras, setExtras] = useState<ExtrasState | null>(null);
  const extrasState = useRef<ExtrasState | null>(null);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [extrasBusy, setExtrasBusy] = useState(false);
  const extrasLock = useRef(false);
  const [extrasNotice, setExtrasNotice] = useState<string | null>(null);
  const [agentPreview, setAgentPreview] = useState<RulePreview | null>(null);
  const [draftProposal, setDraftProposal] = useState<{ item: ExtraItem; model: string; requestKey: string } | null>(null);

  const [section, setSection] = useState<CoreSection>('overview');
  const [ask, setAsk] = useState<{ utterance: string; outcome: MorphOutcome } | null>(null);
  const [pending, setPending] = useState<PendingWrite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    if (extrasTool) void extrasTool.read().then((state) => { if (live) { extrasState.current = state; setExtras(state); } }, (cause: unknown) => { if (live) { extrasState.current = null; setExtras(null); setError(cause instanceof Error ? cause.message : 'Extras records could not be read.'); } });
    return () => { live = false; };
  }, [extrasTool, revision]);

  const runExtras: ExtrasRun = useCallback(async (perform, notice) => {
    if (!mapped || !extrasTool || extrasLock.current) return false;
    extrasLock.current = true; setExtrasBusy(true); setError(null); setExtrasNotice(null);
    try {
      const before = extrasState.current;
      await perform();
      const next = await extrasTool.read(); extrasState.current = next; setExtras(next);
      if (before && (before.inputHash !== next.inputHash || before.ruleHash !== next.ruleHash || before.kept !== next.kept)) refreshStore();
      setExtrasNotice(notice);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Extras could not finish that operation.');
      return false;
    } finally { extrasLock.current = false; setExtrasBusy(false); }
  }, [mapped, extrasTool, refreshStore]);

  const nowFn = useMemo(() => (now ? () => now : undefined), [now]);
  const prompt = useMorfPrompt({ hub: bridge, authorizer, extractor, chooser, now: nowFn, confirmEveryWrite: Boolean(item) });
  const { busy, lastReceipt: receipt } = prompt;

  /** Maps the shared prompt's result back onto this screen's existing state. */
  const show = useCallback((result: PromptResult) => {
    if (result.kind === 'answer') setAsk({ utterance: result.utterance, outcome: result.outcome });
    else if (result.kind === 'receipt') { setAsk(null); setPending(null); }
    else if (result.kind === 'confirm') setPending(result.pending);
    else if (result.kind === 'error') setError(result.message);
  }, []);

  const handleUtterance = useCallback(
    async (utterance: string) => {
      if (!utterance.trim() || busy || extrasBusy) return;
      setError(null);
      setDataOpen(false);
      setOsOpen(false);
      if (!mapped) {
        const financial = resolveFinancialWorkspaceIntent(utterance, { now: now ?? new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        setBusinessTool(null); setJobsOpen(false); setExtrasOpen(false); setAsk(null); setPending(null);
        if (financial) setSection(financial.section);
        else show(await prompt.submit(utterance));
        return;
      }
      const jobDepositRequest = /^(?:record|add|log|enter)\s+(?:(?:a|the|my|our|received)\s+)*(?:(?:job|project|customer)\s+)?deposit\b/i.test(utterance.trim()) && !/\b(?:refund|return|returned|correction|requirement|policy|rule)\b/i.test(utterance);
      if (jobDepositRequest) {
        setBusinessTool(null); setInventoryCommand(null); setMoneyCommand(null); setJobsView('all'); setJobsCommand(null); setJobsOpen(true); setExtrasOpen(false); setAsk(null); setPending(null); prompt.clearReceipt();
        setExtrasNotice('Choose the accepted job in Jobs and record its received deposit with the original transaction evidence.');
        return;
      }
      const financialIntent = resolveFinancialWorkspaceIntent(utterance, { now: now ?? new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
      if (financialIntent) {
        setBusinessTool(null); setInventoryCommand(null); setJobsOpen(false); setJobsCommand(null); setExtrasOpen(false); setAsk(null); setPending(null); prompt.clearReceipt(); setSection(financialIntent.section);
        setMoneyCommand(financialIntent.section === 'money' ? { ...financialIntent, id: crypto.randomUUID() } : null);
        setExtrasNotice(financialIntent.notice ?? null);
        return;
      }
      const toolNavigation = /^(?:show|open|view|list)\s+(?:(?:my|the)\s+)?(inventory|stock|materials|routines|automations)\b/i.exec(utterance.trim());
      if (toolNavigation) {
        setBusinessTool(/routine|automation/i.test(toolNavigation[1]!) ? 'routines' : 'inventory');
        setInventoryCommand(null); setJobsOpen(false); setExtrasOpen(false); setAsk(null); return;
      }
      if (/\b(?:inventory|stock|materials?)\b/i.test(utterance) && /\b(?:add|create|update|set|adjust|change|receiv\w*|reserv\w*|consum\w*|use|used|using|release|return\w*|count|recount|record|remove|reduce|increase|decrease)\b/i.test(utterance)) {
        setBusinessTool('inventory'); setInventoryCommand({ id: crypto.randomUUID(), text: utterance });
        setJobsOpen(false); setExtrasOpen(false); setAsk(null); return;
      }
      const leavingTool = /^(?:show|open|view|list|find)\s+(?:(?:my|the)\s+)?(?:jobs|leads|follow[ -]?ups|extras?|change orders?|customers|estimates|invoices|schedule|money|overview)\b/i.test(utterance.trim());
      if (businessTool === 'inventory' && !leavingTool) { setInventoryCommand({ id: crypto.randomUUID(), text: utterance }); return; }
      if (businessTool === 'routines' && !leavingTool) { setExtrasNotice('Review the routine scope below. Enabling or disabling it requires its explicit controls.'); return; }
      setBusinessTool(null);
      const jobsNavigation = /^(?:show|open|view|list)\s+(?:my\s+)?(jobs|leads|follow[ -]?ups)[.!]?$/i.exec(utterance.trim());
      if (jobsNavigation || /^i need customers[.!]?$/i.test(utterance.trim())) { setJobsView(jobsNavigation?.[1]?.toLowerCase() === 'jobs' ? 'all' : /follow/i.test(jobsNavigation?.[1] ?? '') ? 'followups' : 'leads'); setJobsCommand(null); setJobsOpen(true); setExtrasOpen(false); setAsk(null); return; }
      if (!jobsOpen && !extrasOpen && /\bdeposits?\b/i.test(utterance) && /\b(?:schedul\w*|book\w*)\b/i.test(utterance)) { setJobsView('all'); setJobsCommand({ id: crypto.randomUUID(), text: utterance }); setJobsOpen(true); setAsk(null); return; }
      const leavesJobs = /^(?:show|open|view|list)\s+(?:my\s+)?(?:extras?|change orders?|customers|estimates|invoices|schedule|money|overview)[.!]?$/i.test(utterance.trim());
      if (jobsOpen && !leavesJobs) { setJobsCommand({ id: crypto.randomUUID(), text: utterance }); return; }
      setJobsOpen(false);
      if (/^keep doing it this way[.!]?$/i.test(utterance.trim()) && extrasOpen && extrasTool) { await runExtras(() => extrasTool.keep(), 'Extras kept in Your tools.'); return; }
      const namesExtras = /\bextras?\b|\bchange orders?\b/i.test(utterance);
      if (namesExtras && /^(?:show|open|view|find|list)\b/i.test(utterance.trim())) { setExtrasOpen(true); setAsk(null); return; }
      if (extrasOpen || namesExtras || (/\bcommercial\b/i.test(utterance) && /\bpurchase orders?\b/i.test(utterance))) {
        setExtrasOpen(true); setAsk(null); setDraftProposal(null); setAgentPreview(null);
        if (!extras || !extrasTool) { setError('Extras data is still opening. Try that again in a moment.'); return; }
        if (extras.items.length > 100) { setError('This agent view supports up to 100 extras. Use the tool controls for this larger set.'); return; }
        let notice = 'Agent proposal ready for review.';
        const planned = await runExtras(async () => {
          const planner = extrasPlanner ?? currentViewsBridge()?.planExtras;
          if (!planner) throw new Error('Agent interpretation needs the SkimpCode app with a selected connection. Extras controls still work.');
          const context = { utterance, kept: extras.kept, commercialPoRequired: extras.rules.commercialPoRequired, schedulingDepositPercent: extras.rules.schedulingDepositPercent,
            items: extras.items.map((item) => ({ id: item.id, title: item.title, job: item.job, amountCents: item.amountCents, currency: item.currency, fingerprint: item.fingerprint, group: item.group })) };
          if (!businessAgentContextFits(context)) throw new Error('Agent context exceeds the supported size. Use Extras controls for this business.');
          const answer = await planner(context);
          if (!answer.ok) throw new Error(answer.error);
          if (answer.proposal.kind === 'clarify') notice = answer.proposal.message;
          else if (answer.proposal.kind === 'open') notice = 'Extras is showing current business records.';
          else if (answer.proposal.kind === 'preview-rule') {
            if (!extras.kept) throw new Error('Keep Extras before changing its rules.');
            setAgentPreview(await extrasTool.preview(withCommercialPo(extras.source, answer.proposal.commercialPoRequired)));
            notice = 'Agent proposed a rule change. Review affected work before applying it.';
          } else if (answer.proposal.kind === 'preview-deposit-rule') {
            if (!extras.kept) throw new Error('Keep Extras before changing its rules.');
            setAgentPreview(await extrasTool.preview(withSchedulingDeposit(extras.source, answer.proposal.percent)));
            notice = 'Agent proposed a scheduling deposit rule. Review affected jobs before applying it.';
          } else {
            const proposal = answer.proposal;
            const item = extras.items.find((row) => row.id === proposal.extraId && row.fingerprint === proposal.fingerprint && row.group === 'ready');
            if (!item) throw new Error('The proposed work is not ready or changed. Review Extras again.');
            setDraftProposal({ item, model: answer.model, requestKey: crypto.randomUUID() });
          }
        }, '');
        if (planned) setExtrasNotice(notice);
        return;
      }
      setExtrasOpen(false);
      show(await prompt.submit(utterance));
    },
    [mapped, busy, extrasBusy, extrasOpen, extrasTool, extras, extrasPlanner, runExtras, prompt.submit, prompt.clearReceipt, show, jobsOpen, businessTool, now],
  );

  const applyWrite = useCallback(
    async (p: PendingWrite) => {
      if (!mapped) { setPending(null); setSection('invoices'); return; }
      setError(null);
      show(await prompt.confirm(p));
    },
    [mapped, prompt.confirm, show],
  );

  const voice = useVoiceAsk(bridge, (said) => void handleUtterance(said));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const said = text;
    setText('');
    void handleUtterance(said);
  };

  const openSection = (next: CoreSection) => {
    setBusinessTool(null); setInventoryCommand(null);
    setMoneyCommand(null); setExtrasNotice(null);
    setSection(next);
    setAsk(null);
    setOsOpen(false);
    setExtrasOpen(false);
    setDataOpen(false);
    setJobsOpen(false);
    setJobsCommand(null);
    setAgentPreview(null); setDraftProposal(null);
  };

  // The page's rail opens a part the way its button in this rail would.
  const openItem = useRef<(item: RailItem) => void>(() => undefined);
  openItem.current = (item) => {
    if ((SECTIONS as readonly string[]).includes(item)) { openSection(item as CoreSection); return; }
    openSection(section);
    if (item === 'os') setOsOpen(true);
    else if (item === 'extras') setExtrasOpen(true);
    else if (item === 'jobs') { setJobsView('all'); setJobsOpen(true); }
    else if (item === 'data') setDataOpen(true);
    else if (item === 'inventory' || item === 'routines') setBusinessTool(item);
  };
  useEffect(() => { if (item) openItem.current(item); }, [item]);

  return (
    <div className="morf" data-morf-workspace data-item={item}>
      {item ? null : <aside className="morf__rail" aria-label="Your software">
        <div className="morf__brand">
          <span className="morf__mark" aria-hidden />
          <span>Your software</span>
        </div>
        <nav className="morf__nav">
          {SECTIONS.map((s) => (
            <button
              key={s}
              type="button"
              className={`morf__navitem ${!ask && !osOpen && !extrasOpen && !dataOpen && !jobsOpen && !businessTool && section === s ? 'is-active' : ''}`}
              aria-current={!ask && !osOpen && !extrasOpen && !dataOpen && !jobsOpen && !businessTool && section === s ? 'page' : undefined}
              onClick={() => openSection(s)}
            >
              {CORE_SECTION_LABEL[s]}
            </button>
          ))}
        </nav>
        <div className="morf__tools"><p>Your tools</p>
          <button type="button" className={`morf__toolitem ${osOpen ? 'is-active' : ''}`} aria-current={osOpen ? 'page' : undefined} onClick={() => { setOsOpen(true); setBusinessTool(null); setExtrasOpen(false); setDataOpen(false); setJobsOpen(false); setAsk(null); }}>Money Finder &amp; OS</button>
          <button type="button" className={`morf__toolitem ${extrasOpen && !osOpen && !dataOpen && !jobsOpen && !businessTool ? 'is-active' : ''}`} aria-current={extrasOpen && !osOpen && !dataOpen && !jobsOpen && !businessTool ? 'page' : undefined} onClick={() => { setOsOpen(false); setBusinessTool(null); setExtrasOpen(true); setDataOpen(false); setJobsOpen(false); setAsk(null); }}>{extras?.kept ? 'Extras' : 'Set up Extras'}</button>
          <button type="button" className={`morf__toolitem ${jobsOpen ? 'is-active' : ''}`} aria-current={jobsOpen ? 'page' : undefined} onClick={() => { setOsOpen(false); setBusinessTool(null); setJobsView('all'); setJobsCommand(null); setJobsOpen(true); setDataOpen(false); setExtrasOpen(false); setAsk(null); }}>Jobs</button>
          {(['inventory', 'routines'] as const).map((name) => <button key={name} type="button" className={`morf__toolitem ${businessTool === name ? 'is-active' : ''}`} aria-current={businessTool === name ? 'page' : undefined} onClick={() => { setOsOpen(false); setBusinessTool(name); setInventoryCommand(null); setDataOpen(false); setJobsOpen(false); setExtrasOpen(false); setAsk(null); }}>{name === 'inventory' ? 'Inventory' : 'Routines'}</button>)}
          <button type="button" className={`morf__toolitem ${dataOpen ? 'is-active' : ''}`} aria-current={dataOpen ? 'page' : undefined} onClick={() => { setOsOpen(false); setBusinessTool(null); setDataOpen(true); setJobsOpen(false); setExtrasOpen(false); setAsk(null); }}>Data & recovery</button>
        </div>
        <p className="morf__railfoot">Type below to fill this in.</p>
      </aside>}

      <main className="morf__main">
        {mapped ? <AwakeBusinessRoutines authorizer={authorizer} suspended={status !== 'ready' || busy || extrasBusy} /> : null}
        <div className="morf__scroll">
          {status === 'error' ? (
            <p className="morf__notice" role="alert">Couldn't open your business data on this Mac.</p>
          ) : status !== 'ready' || !fetcher ? (
            <p className="morf__notice" aria-live="polite">Setting up your software…</p>
          ) : osOpen && store ? (
            <AdaptiveOsWorkspace
              store={store}
              asOfDate={(now ?? new Date()).toISOString().slice(0, 10)}
              onRequestUpgrade={appAccess.state === 'wall' ? () => void bridge.openCheckout?.('business') : undefined}
            />
          ) : !mapped && store ? (
            <NativeFinanceBoundary store={store} legacyInvoices={section === 'invoices' && !jobsOpen && !extrasOpen && !dataOpen && businessTool === null} />
          ) : businessTool ? (
            <RetainedBusinessTools name={businessTool} authorizer={authorizer} busy={extrasBusy || busy} run={runExtras} command={inventoryCommand} inventoryPlanner={inventoryPlanner} />
          ) : jobsOpen ? (
            <JobsWorkspace authorizer={authorizer} command={jobsCommand} planner={jobsPlanner} initialView={jobsView} powers={bridge.zetaPowers} />
          ) : dataOpen && recovery && importer ? (
            <BusinessDataView recovery={recovery} importer={importer} busy={extrasBusy || busy} run={runExtras} />
          ) : extrasOpen ? (
            extras && extrasTool ? <>
              {draftProposal ? <section className="extras__proposal" data-extra-proposal aria-label="Draft proposal">
                <h2>Prepare this draft?</h2><p>{draftProposal.item.title} · {draftProposal.item.job} · {formatUsdCents(draftProposal.item.amountCents)}</p>
                <p>Proposed by {draftProposal.model}. Current acceptance, job terms and allocation will be checked again.</p>
                <button type="button" className="morf__btn morf__btn--primary" disabled={extrasBusy} onClick={() => void (async () => { if (await runExtras(() => extrasTool.prepareDraft(draftProposal.item.id, draftProposal.requestKey, draftProposal.item.fingerprint), 'Draft saved. Work allocated once. Nothing sent to the customer.')) setDraftProposal(null); })()}>Prepare this draft</button>
                <button type="button" className="morf__btn" disabled={extrasBusy} onClick={() => setDraftProposal(null)}>Cancel proposal</button>
              </section> : null}
              <ExtrasToolView state={extras} tool={extrasTool} busy={extrasBusy || busy} run={runExtras} agentPreview={agentPreview} />
            </> : <p className="morf__notice">Reading extra work…</p>
          ) : ask ? (
            <MorphAnswer ask={ask} fetcher={fetcher} onBack={() => setAsk(null)} onPick={(id) => setAsk({ utterance: ask.utterance, outcome: morphPick(id, ask.utterance, { catalog: coreFiveCatalog, now }) })} reduced={!!reduced} />
          ) : section === 'invoices' && invoiceRuntime ? (
            <NativeFinanceBoundary store={store!}><NativeInvoicesWorkspace invoices={invoiceRuntime.invoices} settlements={invoiceRuntime.settlements} textReview={textReview} /></NativeFinanceBoundary>
          ) : section === 'money' && invoiceRuntime ? (
            <NativeFinanceBoundary store={store!}><NativeMoneyWorkspace key={moneyCommand?.id ?? 'money'} settlements={invoiceRuntime.settlements} initialRange={moneyCommand?.range} billingRule={moneyCommand?.billingRule} moneyPanel={moneyCommand?.moneyPanel} authorize={authorizer} /></NativeFinanceBoundary>
          ) : section === 'overview' ? (
            <HomeGrid key={revision} catalog={coreFiveCatalog} layout={CORE_FIVE_LAYOUT} fetcher={fetcher} />
          ) : (
            <FocusedWidget key={`${section}-${revision}`} spec={coreFiveCatalog.widgets.find((w) => w.id === CORE_SECTION_WIDGET[section])!} fetcher={fetcher} reduced={!!reduced} />
          )}
        </div>

        <AnimatePresence>
          {pending && mapped ? (
            <motion.div className="morf__card morf__card--confirm" role="alertdialog" aria-label="Confirm change" initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <p>{pending.summary}?</p>
              <div className="morf__cardactions">
                <button type="button" className="morf__btn morf__btn--primary" onClick={() => void applyWrite(pending)}>Yes, do it</button>
                <button type="button" className="morf__btn" onClick={() => setPending(null)}>Cancel</button>
              </div>
            </motion.div>
          ) : null}
          {receipt && mapped ? (
            <motion.div className="morf__card morf__card--receipt" data-receipt initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <span className="morf__check" aria-hidden>✓</span>
              <p>{receipt.summary}</p>
              <button type="button" className="morf__btn" onClick={prompt.clearReceipt}>Dismiss</button>
              <small>{receipt.amountField ? 'Wrong amount? Say “no, it was $4,500”.' : 'Say a change to correct it.'}</small>
            </motion.div>
          ) : null}
        </AnimatePresence>

        {error ? <p className="morf__error" role="alert">{error}</p> : null}
        {extrasNotice ? <p className="morf__extra-notice" role="status">{extrasNotice}</p> : null}

        <form className="morf__composer" onSubmit={submit}>
          <span className={`morf__orb ${busy || extrasBusy ? 'is-busy' : ''} ${voice.state === 'listening' ? 'is-listening' : ''}`} aria-hidden />
          <input
            ref={inputRef}
            className="morf__input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={voice.heard || (item ? 'Ask, or say what to add or change…' : 'Ask, or tell SkimpCode what to add…')}
            aria-label={item ? 'Ask, or say what to add or change' : 'Ask SkimpCode or tell it what to change'}
            disabled={busy || extrasBusy}
          />
          {item ? null : <MicButton bridge={bridge} hold ownsHold beforeStart={voice.beforeStart} onText={voice.onText} onState={voice.onState} className="morf__mic" />}
        </form>
      </main>
    </div>
  );
}

function FocusedWidget({ spec, fetcher, reduced }: { spec: WidgetSpec; fetcher: ViewFetcher; reduced: boolean }) {
  return (
    <motion.section className="morf__focus" data-widget-id={spec.id} initial={reduced ? false : { opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }}>
      <h2 className="morf__title">{spec.title}</h2>
      <LiveWidget spec={spec} params={{ ...spec.defaultParams }} fetcher={fetcher} />
    </motion.section>
  );
}

function MorphAnswer({ ask, fetcher, onBack, onPick, reduced }: { ask: { utterance: string; outcome: MorphOutcome }; fetcher: ViewFetcher; onBack: () => void; onPick: (id: string) => void; reduced: boolean }) {
  const { outcome } = ask;
  if (outcome.ok) {
    const spec = coreFiveCatalog.widgets.find((w) => w.id === outcome.plan.widgetId);
    if (spec) {
      return (
        <motion.section className="morf__focus" data-morph="plan" data-widget-id={spec.id} initial={reduced ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}>
          <button type="button" className="morf__back" onClick={onBack}>← Back</button>
          <p className="morf__explanation">{outcome.plan.explanation}</p>
          <LiveWidget spec={spec} params={outcome.plan.params} fetcher={fetcher} />
        </motion.section>
      );
    }
  }
  const suggestions = outcome.ok ? [] : outcome.suggestions.map((id) => coreFiveCatalog.widgets.find((w) => w.id === id)).filter((w): w is WidgetSpec => !!w);
  return (
    <section className="morf__focus" data-morph={outcome.ok ? 'invalid' : outcome.reason}>
      <button type="button" className="morf__back" onClick={onBack}>← Back</button>
      <p className="morf__explanation">{outcome.ok ? 'That widget is not in your software.' : outcome.reason === 'no_widget' ? 'Nothing in your five sections answers that yet.' : 'That could be more than one thing — pick one:'}</p>
      {suggestions.length ? (
        <div className="morf__suggestions">
          {suggestions.map((w) => (
            <button key={w.id} type="button" className="morf__btn" onClick={() => onPick(w.id)}>{w.title}</button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function LiveWidget({ spec, params, fetcher }: { spec: WidgetSpec; params: Record<string, unknown>; fetcher: ViewFetcher }): ReactNode {
  const state = useViewResult(spec, params, fetcher);
  if (state.status === 'ready') return <WidgetView spec={spec} result={state.result} />;
  return (
    <WidgetFrame spec={spec}>
      {state.status === 'loading' ? <p aria-live="polite">Reading {spec.title.toLowerCase()}…</p> : <p role="alert">{state.message}</p>}
    </WidgetFrame>
  );
}
