import { useEffect, useState } from 'react';
import { JOB_TRADES, type JobInquiryDetails, type JobTrade } from '../../data/job-trades';
import type { JobItem, JobsTool } from '../../data/jobs-tool';
import type { JobsRequest, JobsRun } from './JobsWorkspace';

export interface TradeIntakeForm { trade: JobTrade | ''; site: string; requestSummary: string; contactInstructions: string }
export const emptyTradeIntake: TradeIntakeForm = { trade: '', site: '', requestSummary: '', contactInstructions: '' };
export const tradeIntake = (value: TradeIntakeForm): JobInquiryDetails | undefined => value.trade ? { ...value, trade: value.trade } : undefined;

export function TradeInquiryFields({ value, onChange, busy, label }: { value: TradeIntakeForm; onChange: (value: TradeIntakeForm) => void; busy: boolean; label: string }) {
  return <>
    <label>Trade<select aria-label={`Trade for ${label}`} value={value.trade} disabled={busy} onChange={(event) => onChange({ ...value, trade: event.target.value as TradeIntakeForm['trade'] })}>
      <option value="">Choose trade when known</option>{Object.entries(JOB_TRADES).map(([key, trade]) => <option key={key} value={key}>{trade.label}</option>)}
    </select></label>
    {value.trade ? <>
      <label>Site or service address<input aria-label={`Site for ${label}`} value={value.site} maxLength={500} required disabled={busy} onChange={(event) => onChange({ ...value, site: event.target.value })} /></label>
      <label>Customer request<textarea aria-label={`Customer request for ${label}`} value={value.requestSummary} maxLength={2000} placeholder={JOB_TRADES[value.trade].prompt} required disabled={busy} onChange={(event) => onChange({ ...value, requestSummary: event.target.value })} /></label>
      <label>Contact instructions<input aria-label={`Contact instructions for ${label}`} value={value.contactInstructions} maxLength={500} placeholder="Who to contact, how and when" required disabled={busy} onChange={(event) => onChange({ ...value, contactInstructions: event.target.value })} /></label>
    </> : null}
  </>;
}

export function JobIntake({ job, tool, busy, run, request }: { job: JobItem; tool: JobsTool; busy: boolean; run: JobsRun; request: JobsRequest }) {
  const [value, setValue] = useState<TradeIntakeForm>(job.inquiry ?? emptyTradeIntake);
  useEffect(() => { setValue(job.inquiry ?? emptyTradeIntake); }, [job.inquiry?.trade, job.inquiry?.site, job.inquiry?.requestSummary, job.inquiry?.contactInstructions]);
  return <details><summary>Trade intake and contact</summary>
    {job.inquiry ? <p>{JOB_TRADES[job.inquiry.trade].label} · {job.inquiry.site}<br />{job.inquiry.requestSummary}<br />Contact: {job.inquiry.contactInstructions}</p> : <p className="extras__quiet">Add trade and site details to this existing job.</p>}
    <form onSubmit={(event) => { event.preventDefault(); const details = tradeIntake(value); if (details) void run(() => tool.setInquiryDetails(job.id, details, request(`${job.id}:intake`, [details, job.fingerprint]), job.fingerprint), 'Trade intake saved. Future work uses these contact instructions.'); }}>
      <TradeInquiryFields value={value} onChange={setValue} busy={busy} label={job.number} />
      <button type="submit" className="morf__btn" disabled={busy || !value.trade}>Save trade intake</button>
    </form>
  </details>;
}
