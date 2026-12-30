import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { ArrowLeft, Check, ChevronRight, CircleHelp, CornerDownLeft, LoaderCircle, X } from 'lucide-react';
import type { ClarificationPrompt, ConversationTurn } from './workspaceClient';

/* -------------------------------------------------------------------------------------------------
 * Step trace
 *
 * One collapsible line per turn. While the host works it shows a shimmering label and the step in
 * flight; once settled it shows the step count and the real wall time. Rows sit on a hairline rail
 * and appear only as the host reports them: no invented pacing, no fake "thinking".
 * -----------------------------------------------------------------------------------------------*/

export function formatMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${ms < 1 ? ms.toFixed(2) : ms < 100 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

const WORKING_STATES = new Set(['RESOLVING', 'EXECUTING']);

export const isTurnWorking = (turn: ConversationTurn) => WORKING_STATES.has(turn.lifecycleState);

export function StageTrace({ turn }: { readonly turn: ConversationTurn }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const working = isTurnWorking(turn);
  const { steps } = turn;
  const failed = steps.filter((s) => s.ok === false).length;
  const live = working ? steps[steps.length - 1] : undefined;
  const inputs =
    turn.inputBindings && Object.keys(turn.inputBindings).length > 0 ? JSON.stringify(turn.inputBindings) : '';
  const hasMeta = Boolean(turn.executionPath) || turn.lookupMs > 0 || inputs.length > 0;
  const expandable = steps.length > 0 || hasMeta;

  return (
    <div className={`islx-trace${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="islx-trace__head"
        aria-expanded={expandable ? open : undefined}
        aria-controls={expandable ? panelId : undefined}
        disabled={!expandable}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronRight className="islx-trace__chev" size={13} strokeWidth={1.8} aria-hidden="true" />
        {working ? (
          <span className="islx-shimmer" data-text="Working">
            Working
          </span>
        ) : (
          <span>{steps.length > 0 ? `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}` : 'Details'}</span>
        )}
        {live ? <span className="islx-trace__live">{live.label}</span> : null}
        {!working && failed > 0 ? <span className="islx-trace__failed">{failed} failed</span> : null}
        {!working && turn.totalWallMs > 0 ? <span className="islx-trace__time">{formatMs(turn.totalWallMs)}</span> : null}
      </button>

      {expandable ? (
        <div className="islx-trace__panel" id={panelId} inert={!open}>
          <div className="islx-trace__clip">
            {steps.length > 0 ? (
              <ol className="islx-trace__rows">
                {steps.map((step, i) => {
                  const state = step.ok === false ? 'error' : working && i === steps.length - 1 ? 'running' : 'done';
                  return (
                    <li key={step.id} className={`islx-trace__row is-${state}`} style={{ '--i': i } as CSSProperties}>
                      <span className="islx-trace__state" aria-hidden="true">
                        {state === 'running' ? (
                          <LoaderCircle size={12} strokeWidth={2} />
                        ) : state === 'error' ? (
                          <X size={12} strokeWidth={2} />
                        ) : (
                          <Check size={12} strokeWidth={2} />
                        )}
                      </span>
                      <span className="islx-trace__name">{step.label}</span>
                      {step.detail ? (
                        <span className="islx-trace__detail" title={step.detail}>
                          {step.detail}
                        </span>
                      ) : null}
                      {step.durationMs !== undefined ? (
                        <span className="islx-trace__ms">{formatMs(step.durationMs)}</span>
                      ) : null}
                      <span className="islx-sr-only">
                        {state === 'running' ? 'in progress' : state === 'error' ? 'failed' : 'done'}
                      </span>
                    </li>
                  );
                })}
              </ol>
            ) : null}
            {hasMeta ? (
              <dl className="islx-trace__meta">
                {turn.executionPath ? (
                  <div>
                    <dt>Path</dt>
                    <dd>{turn.executionPath}</dd>
                  </div>
                ) : null}
                {turn.lookupMs > 0 ? (
                  <div>
                    <dt>Lookup</dt>
                    <dd>{formatMs(turn.lookupMs)}</dd>
                  </div>
                ) : null}
                {inputs ? (
                  <div>
                    <dt>Inputs</dt>
                    <dd title={inputs}>{inputs}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------------------------------
 * Questionnaire
 *
 * The agent's clarifying questions, one at a time: pick one (with Other) or type an answer, a
 * stepper when there are several, a review before sending, then a compact read-only summary.
 * Keyboard: arrows move between choices, number keys pick, Enter goes on. Keyboard steps swap
 * instantly; pointer steps slide 8 px so the direction reads. Adapted from chatcn.
 * -----------------------------------------------------------------------------------------------*/

export interface QuestionnaireOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface QuestionnaireQuestion {
  readonly id: string;
  readonly type: 'single' | 'text';
  readonly title: string;
  readonly description?: string;
  readonly options?: readonly QuestionnaireOption[];
  /** Adds an Other choice with its own text field. */
  readonly allowOther?: boolean;
  readonly placeholder?: string;
}

export interface QuestionnaireAnswer {
  /** Option id, or OTHER, for `single`. */
  readonly choice?: string;
  /** Text typed into Other. */
  readonly other?: string;
  /** Text answer, for `text`. */
  readonly text?: string;
}

export type QuestionnaireAnswers = Readonly<Record<string, QuestionnaireAnswer>>;

const OTHER = '__other';

function isAnswered(q: QuestionnaireQuestion, a: QuestionnaireAnswer | undefined): boolean {
  if (!a) return false;
  if (q.type === 'text') return (a.text ?? '').trim().length > 0;
  if (!a.choice) return false;
  return a.choice !== OTHER || (a.other ?? '').trim().length > 0;
}

/** The answer as one readable line, for the summary and for the reply sent to the agent. */
export function describeAnswer(q: QuestionnaireQuestion, a: QuestionnaireAnswer | undefined): string | undefined {
  if (!a || !isAnswered(q, a)) return undefined;
  if (q.type === 'text') return (a.text ?? '').trim();
  return a.choice === OTHER ? (a.other ?? '').trim() : q.options?.find((o) => o.id === a.choice)?.label;
}

/** Roving tab stop: the picked choice, or the first one. */
function tabIndexFor(q: QuestionnaireQuestion, a: QuestionnaireAnswer | undefined): number {
  if (!a?.choice) return 0;
  if (a.choice === OTHER) return q.options?.length ?? 0;
  return Math.max(0, q.options?.findIndex((o) => o.id === a.choice) ?? 0);
}

function OptionRow({
  index,
  tabbable,
  label,
  description,
  checked,
  onPick,
  children,
}: {
  readonly index: number;
  readonly tabbable: boolean;
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onPick: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <div className={`islx-q__opt${checked ? ' is-checked' : ''}`}>
      <button
        type="button"
        role="radio"
        aria-checked={checked}
        data-option-index={index}
        tabIndex={tabbable ? 0 : -1}
        className="islx-q__optbtn"
        onClick={onPick}
      >
        <kbd className="islx-kbd" aria-hidden="true">
          {index + 1}
        </kbd>
        <span className="islx-q__optlabel">
          <span>{label}</span>
          {description ? <span className="islx-q__optdesc">{description}</span> : null}
        </span>
        <span className="islx-q__radio" aria-hidden="true" />
      </button>
      {children}
    </div>
  );
}

export interface QuestionnaireProps extends Omit<ComponentPropsWithoutRef<'section'>, 'title' | 'onSubmit'> {
  readonly questions: readonly QuestionnaireQuestion[];
  readonly title: string;
  /** Tooltip on the title, e.g. the host's clarification code. */
  readonly hint?: string;
  /** Answered: show the compact read-only summary. */
  readonly submitted?: boolean;
  readonly submitLabel?: string;
  readonly onSubmit: (answers: QuestionnaireAnswers) => void;
}

export function Questionnaire({
  questions,
  title,
  hint,
  submitted = false,
  submitLabel = 'Send',
  onSubmit,
  className,
  ...props
}: QuestionnaireProps) {
  const [answers, setAnswers] = useState<QuestionnaireAnswers>({});
  const [step, setStep] = useState(0);
  const [slide, setSlide] = useState<{ readonly dir: 1 | -1; readonly on: boolean }>({ dir: 1, on: false });
  const rootRef = useRef<HTMLElement>(null);
  const focusedInside = useRef(false);
  const headingId = useId();
  const total = questions.length;
  // A review step only earns its place when there is more than one answer to check.
  const lastStep = total > 1 ? total : total - 1;
  const reviewing = total > 1 && step === total;
  const question = reviewing ? undefined : questions[step];
  const answer = question ? answers[question.id] : undefined;
  const answered = question ? isAnswered(question, answer) : true;

  const setAnswer = (id: string, next: QuestionnaireAnswer) => setAnswers((prev) => ({ ...prev, [id]: next }));

  const go = (to: number, keyboard: boolean) => {
    const target = Math.max(0, Math.min(lastStep, to));
    if (target === step) return;
    setSlide({ dir: target > step ? 1 : -1, on: !keyboard });
    setStep(target);
  };

  const advance = (keyboard: boolean) => {
    if (step >= lastStep) onSubmit(answers);
    else go(step + 1, keyboard);
  };

  // After a step change, keep keyboard users where they were: the picked choice, the field, or Send.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !focusedInside.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && !root.contains(active)) return;
    const target =
      root?.querySelector<HTMLElement>('.islx-q__body [aria-checked="true"]') ??
      root?.querySelector<HTMLElement>('.islx-q__body [data-option-index="0"], .islx-q__body input, [data-autofocus]');
    target?.focus({ preventScroll: true });
  }, [step]);

  const pick = (q: QuestionnaireQuestion, id: string) => {
    setAnswer(q.id, { ...answers[q.id], choice: id });
    if (id === OTHER) {
      requestAnimationFrame(() =>
        rootRef.current?.querySelector<HTMLInputElement>('[data-slot="other"]')?.focus({ preventScroll: true }),
      );
    }
  };

  const onFieldKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (answered) advance(true);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!question || question.type === 'text') return;
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement) return;
    const options = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[data-option-index]') ?? []);
    const i = options.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next =
        i === -1 ? 0 : event.key === 'ArrowDown' ? (i + 1) % options.length : (i - 1 + options.length) % options.length;
      options[next]?.focus();
      return;
    }
    const n = Number.parseInt(event.key, 10);
    if (!event.metaKey && !event.ctrlKey && !event.altKey && n >= 1 && n <= options.length) {
      event.preventDefault();
      options[n - 1]?.focus();
      options[n - 1]?.click();
      return;
    }
    if (event.key === 'Enter' && target.dataset.optionIndex !== undefined) {
      event.preventDefault();
      // Enter on an unpicked choice picks it; on the picked one it goes on.
      if (target.getAttribute('aria-checked') === 'true' && answered) advance(true);
      else target.click();
    }
  };

  if (submitted) {
    const lines = questions.map((q) => ({ q, text: describeAnswer(q, answers[q.id]) }));
    return (
      <section aria-labelledby={headingId} className={`islx-q-done ${className ?? ''}`} {...props}>
        <p id={headingId} className="islx-q-done__head">
          <Check size={13} strokeWidth={2} aria-hidden="true" />
          {total === 1 ? (lines[0]?.text ?? 'Sent') : 'Sent'}
        </p>
        {total > 1 ? (
          <dl className="islx-q-done__list">
            {lines.map(({ q, text }) => (
              <div key={q.id}>
                <dt>{q.title}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>
    );
  }

  const stepClass = `islx-q__step${slide.on ? ' is-slide' : ''}`;
  const stepStyle = { '--dir': slide.dir } as CSSProperties;
  const optionCount = (question?.options?.length ?? 0) + (question?.allowOther ? 1 : 0);

  return (
    <section
      ref={rootRef}
      aria-labelledby={headingId}
      className={`islx-q ${className ?? ''}`}
      onFocus={() => {
        focusedInside.current = true;
      }}
      onBlur={(event) => {
        // A step swap removes the focused field (relatedTarget null); only a move elsewhere counts as leaving.
        const next = event.relatedTarget as Node | null;
        if (next && !event.currentTarget.contains(next)) focusedInside.current = false;
      }}
      onKeyDown={onKeyDown}
      {...props}
    >
      <header className="islx-q__head">
        <CircleHelp size={15} strokeWidth={1.7} aria-hidden="true" />
        <h3 id={headingId} className="islx-q__title" title={hint}>
          {title}
        </h3>
        {total > 1 ? (
          <nav className="islx-q__steps" aria-label="Questions">
            <span aria-live="polite">{reviewing ? 'Review' : `${step + 1} of ${total}`}</span>
            <ol className="islx-q__segs">
              {questions.map((q, i) => {
                const done = isAnswered(q, answers[q.id]);
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      className={`islx-q__seg${done ? ' is-done' : ''}`}
                      aria-label={`Question ${i + 1}${done ? ', answered' : ''}`}
                      aria-current={i === step ? 'step' : undefined}
                      onClick={(event) => go(i, event.detail === 0)}
                    />
                  </li>
                );
              })}
            </ol>
          </nav>
        ) : null}
      </header>

      <div className="islx-q__body">
        {reviewing ? (
          <div key="review" className={stepClass} style={stepStyle}>
            <p className="islx-q__qtitle islx-q__pad">Check your answers</p>
            <ul className="islx-q__review">
              {questions.map((q, i) => (
                <li key={q.id}>
                  <div className="islx-q__review-text">
                    <span>{q.title}</span>
                    <span>{describeAnswer(q, answers[q.id])}</span>
                  </div>
                  <button
                    type="button"
                    className="islx-ws-mini-btn"
                    aria-label={`Edit ${q.title}`}
                    onClick={(event) => go(i, event.detail === 0)}
                  >
                    Edit
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : question ? (
          <div key={question.id} className={stepClass} style={stepStyle}>
            <div className="islx-q__pad">
              <p id={`${headingId}-q`} className="islx-q__qtitle">
                {question.title}
              </p>
              {question.description ? <p className="islx-q__qdesc">{question.description}</p> : null}
            </div>
            {question.type === 'text' ? (
              <div className="islx-q__pad">
                <input
                  type="text"
                  className="islx-q__input"
                  aria-labelledby={`${headingId}-q`}
                  value={answer?.text ?? ''}
                  placeholder={question.placeholder ?? 'Type your answer…'}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setAnswer(question.id, { text: event.target.value })}
                  onKeyDown={onFieldKeyDown}
                />
              </div>
            ) : (
              <div role="radiogroup" aria-labelledby={`${headingId}-q`} className="islx-q__options">
                {(question.options ?? []).map((option, i) => (
                  <OptionRow
                    key={option.id}
                    index={i}
                    tabbable={i === tabIndexFor(question, answer)}
                    label={option.label}
                    description={option.description}
                    checked={answer?.choice === option.id}
                    onPick={() => pick(question, option.id)}
                  />
                ))}
                {question.allowOther ? (
                  <OptionRow
                    index={optionCount - 1}
                    tabbable={optionCount - 1 === tabIndexFor(question, answer)}
                    label="Other"
                    checked={answer?.choice === OTHER}
                    onPick={() => pick(question, OTHER)}
                  >
                    {answer?.choice === OTHER ? (
                      <div className="islx-q__other">
                        <input
                          type="text"
                          data-slot="other"
                          className="islx-q__input"
                          aria-label="Other answer"
                          value={answer.other ?? ''}
                          placeholder={question.placeholder ?? 'Describe it in a few words…'}
                          autoComplete="off"
                          onChange={(event) => setAnswer(question.id, { ...answer, other: event.target.value })}
                          onKeyDown={onFieldKeyDown}
                        />
                      </div>
                    ) : null}
                  </OptionRow>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <footer className="islx-q__foot">
        {step > 0 ? (
          <button type="button" className="islx-stage-btn is-ghost" onClick={(event) => go(step - 1, event.detail === 0)}>
            <ArrowLeft size={14} strokeWidth={1.8} aria-hidden="true" />
            Back
          </button>
        ) : null}
        <span className="islx-q__spacer" />
        <button
          type="button"
          className="islx-stage-btn is-ember"
          data-testid="questionnaire-next-btn"
          data-autofocus={reviewing ? '' : undefined}
          disabled={!answered}
          onClick={(event) => advance(event.detail === 0)}
        >
          {step >= lastStep ? submitLabel : step === total - 1 ? 'Review' : 'Next'}
          <kbd className="islx-kbd" aria-hidden="true">
            <CornerDownLeft size={10} strokeWidth={2} />
          </kbd>
        </button>
      </footer>
    </section>
  );
}

/* -------------------------------------------------------------------------------------------------
 * Host clarification -> questions, and answers -> the reply that re-runs the request.
 * -----------------------------------------------------------------------------------------------*/

export function clarificationQuestions(c: ClarificationPrompt): QuestionnaireQuestion[] {
  if (c.missingFields.length > 0) {
    return c.missingFields.map((field) => ({ id: field, type: 'text', title: field, placeholder: 'Value…' }));
  }
  const options = c.suggestedReplies.map((label, i) => {
    const candidate = c.candidates[i];
    return { id: `o${i}`, label, description: candidate && !label.includes(candidate) ? candidate : undefined };
  });
  return [
    options.length > 0
      ? { id: 'choice', type: 'single', title: c.question, options, allowOther: true }
      : { id: 'reply', type: 'text', title: c.question, placeholder: 'Reply…' },
  ];
}

export function clarificationReply(
  prompt: string,
  c: ClarificationPrompt,
  questions: readonly QuestionnaireQuestion[],
  answers: QuestionnaireAnswers,
): string {
  if (c.missingFields.length > 0) {
    // ponytail: values with spaces go out JSON-quoted; confirm the host's binding syntax once string inputs appear
    const pairs = c.missingFields.map((field) => {
      const value = (answers[field]?.text ?? '').trim();
      return `${field}=${/\s/.test(value) ? JSON.stringify(value) : value}`;
    });
    return `${prompt.trim()} ${pairs.join(' ')}`;
  }
  const q = questions[0];
  return (q && describeAnswer(q, answers[q.id])) ?? '';
}
