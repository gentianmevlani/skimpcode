import { useEffect, useRef, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { APP_TEST_LIMITS, fixPrompt, foundProblems, problemsOf, type AppTestPlan, type AppTestReport } from '../../../shared/app-test';
import { runBridge } from './desktop';
import { errText } from './model';
import { showComposerMenu, useDismiss } from './ui';
import './test-app.css';

/**
 * The Test app button. SkimpCode itself starts the open project and opens its pages (electron/app-test.ts), so a test
 * works even when no model answers. SKIM1.0 is for what comes after: fixing what broke.
 */
export function TestAppButton({ root, onFix }: {
  readonly root: string | null;
  readonly onFix: (prompt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<AppTestPlan | null>(null);
  const [report, setReport] = useState<AppTestReport | null>(null);
  const [step, setStep] = useState('');
  const [problem, setProblem] = useState('');
  const anchor = useRef<HTMLSpanElement>(null);
  const rootNow = useRef(root);
  rootNow.current = root;
  useDismiss(open, anchor, () => setOpen(false));
  const bridge = runBridge()?.test;

  const look = () => {
    if (!bridge || !root) { setProblem(root ? 'Testing needs the SkimpCode desktop app.' : 'Open a project first.'); return; }
    setProblem('');
    void Promise.all([bridge.plan(root), bridge.last(root)]).then(([next, last]) => {
      if (rootNow.current !== root) return;
      setPlan(next); setReport(last);
    }, (e) => { if (rootNow.current === root) setProblem(errText(e)); });
  };
  useEffect(() => { setPlan(null); setReport(null); setStep(''); setProblem(''); if (open) look(); }, [root]);
  useEffect(() => bridge?.onStep((s) => { if (s.root === rootNow.current) setStep(s.step); }), [bridge]);

  const run = async () => {
    if (!bridge || !root || !plan || step) return;
    setProblem(''); setReport(null); setStep('Starting the app');
    try {
      const done = await bridge.run(root, plan.command);
      if (rootNow.current === root) setReport(done.outcome === 'cancelled' ? null : done);
    } catch (e) { if (rootNow.current === root) { setProblem(errText(e)); look(); } }
    if (rootNow.current === root) setStep('');
  };

  const bad = report?.pages.filter((p) => !p.ok) ?? [];
  const broke = report ? foundProblems(report) : false;
  return (
    <span className="v4-pop-anchor" ref={anchor}>
      <button type="button" className="test-app-key" data-testid="test-app" aria-haspopup="dialog" aria-expanded={open} aria-pressed={Boolean(step)}
        title={step || 'Start the app, open its pages and see what breaks'}
        onClick={() => { if (!open) look(); setOpen(!open); }}>
        <FlaskConical size={14} aria-hidden="true" /><span>{step ? 'Testing' : 'Test app'}</span>
      </button>
      {open ? (
        <div ref={showComposerMenu} className="v4-pop test-app" role="dialog" aria-label="Test app" data-testid="test-app-panel">
          <header>
            <b>{step ? 'Testing your app' : report ? report.verdict : 'Test your app'}</b>
            <p role="status">{step || (report ? `${report.label}, ${new Date(report.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : `SkimpCode starts it and opens up to ${APP_TEST_LIMITS.maxPages} pages in a hidden browser. It never clicks or types.`)}</p>
          </header>
          {problem ? <p className="test-app-problem" role="alert">{problem}</p> : null}
          {plan && !report && !step ? <p className="test-app-command">{plan.running ? <>Already running: {plan.label}</> : <>Runs <code>{plan.command}</code> in this project, and installs what it needs.</>}</p> : null}
          {report && !step ? (
            <>
              <ul>{[...bad, ...report.pages.filter((p) => p.ok)].map((p) => (
                <li key={p.url} data-ok={p.ok || undefined}>
                  {p.screenshot ? <img src={p.screenshot} alt="" /> : <span className="test-app-blank" />}
                  <div><b>{p.path}</b>{p.ok ? <small>Works</small> : problemsOf(p).slice(0, 3).map((x) => <small key={x}>{x}</small>)}</div>
                </li>
              ))}</ul>
              {report.outcome === 'failed' && report.logTail.length ? <pre>{report.logTail.slice(-12).join('\n')}</pre> : null}
              {report.brokenLinks.length ? <p>{report.brokenLinks.length === 1 ? 'One link goes' : `${report.brokenLinks.length} links go`} to a page that does not open.</p> : null}
              {report.skippedActions.length ? <p>Not opened, because they look like an action: {report.skippedActions.slice(0, 5).join(', ')}</p> : null}
            </>
          ) : null}
          <div className="row">
            {step ? <button type="button" className="btn small" onClick={() => { if (root) void bridge?.cancel(root); }}>Stop</button> : (
              <>
                {report && broke ? <button type="button" className="btn small primary" data-testid="test-app-fix" onClick={() => { setOpen(false); onFix(fixPrompt(report)); }}>Have SKIM1.0 fix it</button> : null}
                <button type="button" className={`btn small${report && broke ? '' : ' primary'}`} data-testid="test-app-run" disabled={!plan} onClick={() => void run()}>{report ? 'Test again' : 'Start test'}</button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </span>
  );
}
