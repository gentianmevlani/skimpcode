/**
 * "Show the records": the records behind a card's main figure, added up again, with an honest status (proof.ts).
 * The Mac checks the log for changes since the proof was made and says where each record came from; the phone has no
 * record log, so it shows the proof as built and the first 50 rows (its copy holds the rows, the Mac holds the trail).
 * Owner words only: the technical trail (which lookup, which rules) sits in a tooltip on the foot, never in the text.
 */
import { useEffect, useState, type ReactElement } from 'react';

import {
  describeSources, figureMatches, formatFigure, proofStatus, statusWords, type Proof, type ProofRow, type ProofStatus, type ProofStore,
} from '../proof';
import { moneyExact } from '../say';

export const MAC_ROWS = 500;
export const PHONE_ROWS = 50;

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'Fri, Nov 13' from a day (or a time on that day). Read as a calendar day, never moved by the time zone. */
export function shortDay(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return date;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

const workedOut = (iso: string): string => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};

const plain = (n: number): string => String(Math.round(n * 100) / 100);
const amountOf = (row: ProofRow, unit: Proof['figure']['unit']): string => {
  if (row.amount === null || unit === 'count') return '';
  return unit === 'quantity' ? plain(row.amount) : moneyExact(row.amount);
};

export interface ProofViewProps {
  readonly proof: Proof;
  /** The Mac passes its store: the status is looked at again and each record says where it came from. */
  readonly store?: ProofStore | null;
  readonly place: 'mac' | 'phone';
  /** The phone says which copy these records came from. */
  readonly copyNote?: string;
  readonly onBack?: () => void;
}

export function ProofView({ proof, store, place, copyNote, onBack }: ProofViewProps): ReactElement {
  const { figure } = proof;
  const mac = place === 'mac';
  const [status, setStatus] = useState<ProofStatus>(proof.status);
  const [sources, setSources] = useState<ReadonlyMap<string, string>>(new Map());
  // Looked at again when it opens: a change to these records since the card was made is a reason it may be out of date.
  useEffect(() => {
    setStatus(proof.status);
    setSources(new Map());
    if (!mac || !store) return undefined;
    let alive = true;
    void proofStatus(store, proof).then((s) => { if (alive) setStatus(s); }, () => undefined);
    void describeSources(store, proof.rows).then((s) => { if (alive) setSources(s); }, () => undefined);
    return () => { alive = false; };
  }, [proof, store, mac]);

  const words = statusWords(status);
  const limit = mac ? MAC_ROWS : PHONE_ROWS;
  const shown = proof.rows.slice(0, limit);
  const more = proof.rows.length - shown.length;
  const matches = figureMatches(figure, proof.rows);
  const n = proof.rows.length;
  const records = `${n} ${n === 1 ? 'record' : 'records'}`;
  const addUp = figure.unit === 'money' ? `Added up from these ${records}: ${formatFigure(proof.readded, 'money')}`
    : figure.unit === 'quantity' ? `Added up from these ${records}: ${formatFigure(proof.readded, 'quantity')}`
      : figure.unit === 'each' ? `Each of these ${records} shows ${formatFigure(figure.value, 'each')}`
        : records;
  const hasRows = n > 0;
  const trail = `${proof.queryId} · ${proof.sqlHash ?? 'from the answer itself'} · rules ${proof.contractHash}`;
  const time = workedOut(proof.computedAt);

  return (
    <div className="ma ma-proof" data-place={place}>
      {onBack ? <div><button type="button" className="ma-chip" onClick={onBack}>Back to the answer</button></div> : null}
      <div className="ma-proof__status">
        <span className="ma-proof__badge" data-level={status.level}>{words.title}</span>
        {words.detail ? <span className="ma-proof__detail">{words.detail}</span> : null}
      </div>
      {hasRows || status.level !== 'unknown' ? (
        <>
          <p className="ma-proof__figure"><span>{figure.label}</span>{figure.label ? ': ' : ''}<b>{formatFigure(figure.value, figure.unit)}</b></p>
          <p className="ma-proof__addup" data-mismatch={matches ? undefined : ''}>{addUp}</p>
        </>
      ) : null}
      {hasRows ? (
        <ul className="ma-proof__rows">
          {shown.map((r) => {
            const amount = amountOf(r, figure.unit);
            const source = sources.get(`${r.entity}:${r.id}`);
            return (
              <li key={`${r.entity}:${r.id}`} className="ma-proof__row">
                <span className="ma-proof__what">
                  <span className="ma-proof__label">{r.label}</span>
                  {r.date ? <small>{shortDay(r.date)}</small> : null}
                </span>
                {amount ? <span className="ma-proof__amount">{amount}</span> : null}
                {source ? <small className="ma-proof__source">{source}</small> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {more > 0 ? <p className="ma-proof__more">{mac ? `and ${more} more` : `and ${more} more. The full list is on your Mac.`}</p> : null}
      {hasRows || status.level !== 'unknown' ? (
        <p className="ma-proof__foot" data-trail={trail} title="Worked out from the records above.">
          {time ? `Worked out ${time}` : 'Worked out'}
          {!mac && copyNote ? <span> · {copyNote}</span> : null}
        </p>
      ) : null}
    </div>
  );
}
