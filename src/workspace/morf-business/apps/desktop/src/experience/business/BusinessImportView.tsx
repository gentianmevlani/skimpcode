import { useEffect, useState } from 'react';
import { BUSINESS_IMPORT_FIELDS, businessCsvHeadings, type BusinessImport, type BusinessImportFile } from '../../data/business-import';
import { useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import type { ExtrasRun } from './ExtrasToolView';
import { formatUsdCents as usd } from '../../data/money-format';

type ImportPreview = Awaited<ReturnType<BusinessImport['preview']>>;
const matchingHeadings = (mapping: BusinessImportFile['mapping'] | null, headings: string[]): BusinessImportFile['mapping'] => {
  const next: BusinessImportFile['mapping'] = {};
  for (const field of BUSINESS_IMPORT_FIELDS) {
    const heading = mapping?.[field.key];
    if (heading && headings.includes(heading)) next[field.key] = heading;
  }
  return next;
};

export function BusinessImportView({ importer, busy, run }: { importer: BusinessImport; busy: boolean; run: ExtrasRun }) {
  const [selected, setSelected] = useState<{ name: string; text: string; headings: string[] } | null>(null);
  const [source, setSource] = useState('');
  const [reference, setReference] = useState('');
  const [mapping, setMapping] = useState<BusinessImportFile['mapping']>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [history, setHistory] = useState<Awaited<ReturnType<BusinessImport['history']>>>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const refresh = useRefreshStore();
  const revision = useStoreRevision();
  useEffect(() => { let live = true; void importer.history().then((rows) => { if (live) { setHistory(rows); setHistoryError(null); } }, (cause: unknown) => { if (live) setHistoryError(cause instanceof Error ? cause.message : 'Import history could not be read.'); }); return () => { live = false; }; }, [importer, revision]);
  const file = (): BusinessImportFile => ({ source, name: selected!.name, text: selected!.text, mapping, choices, unbilledReference: reference });
  return <section className="extras__panel" aria-label="Import open work">
    <h2>Bring open work into SkimpCode</h2>
    <p>Import a CSV containing customers, jobs, and open unbilled extras. Map its columns, reconcile counts and amounts, then review identity conflicts before anything is added.</p>
    <p className="extras__quiet">USD · Up to 5 MB and 10,000 work rows · Customer acceptance stays separate · Existing records are never overwritten</p>
    <label>Source name<input aria-label="Import source name" value={source} maxLength={100} disabled={busy} placeholder="Name the system and business this export belongs to" onChange={(event) => { setSource(event.target.value); setPreview(null); setChoices({}); }} /></label>
    <label>Open work CSV<input type="file" aria-label="Open work CSV" accept="text/csv,.csv" disabled={busy} onChange={(event) => {
      const picked = event.target.files?.[0]; event.target.value = ''; setSelected(null); setPreview(null); setChoices({});
      if (!picked) return;
      void run(async () => {
        if (picked.size > 5 * 1024 * 1024) throw new Error('Choose a CSV export no larger than 5 MB.');
        const text = await picked.text(); const headings = businessCsvHeadings(text);
        const saved = source.trim() ? await importer.mappingFor(source) : null;
        setSelected({ name: picked.name, text, headings }); setMapping(matchingHeadings(saved, headings));
      }, 'Export opened. Map its columns and establish the unbilled-work check.');
    }} /></label>
    {selected ? <>
      <p>{selected.name}</p>
      <button type="button" className="morf__btn" disabled={busy || !source.trim()} onClick={() => void run(async () => {
        const saved = await importer.mappingFor(source);
        if (!saved) throw new Error('No accepted column mapping is saved for this source yet.');
        setMapping(matchingHeadings(saved, selected.headings)); setPreview(null);
      }, 'Saved column mapping applied where the new export has matching headings. Review remaining fields.')}>Use saved column mapping</button>
      <div className="business-import__mapping">{BUSINESS_IMPORT_FIELDS.map((field) => <label key={field.key}>{field.label}{field.required ? ' *' : ''}<select aria-label={`Map ${field.label}`} value={mapping[field.key] ?? ''} disabled={busy} onChange={(event) => { setMapping((current) => ({ ...current, [field.key]: event.target.value || undefined })); setPreview(null); }}><option value="">{field.required ? 'Choose a column' : 'Not in this export'}</option>{selected.headings.map((heading) => <option key={heading} value={heading}>{heading}</option>)}</select></label>)}</div>
      <label>Unbilled work evidence<input aria-label="Unbilled work evidence" value={reference} maxLength={500} disabled={busy} placeholder="Reference the source check against prior invoices and allocations" onChange={(event) => { setReference(event.target.value); setPreview(null); }} /></label>
      <p className="extras__quiet">Use this import only after checking that these extras are unbilled in the source system. Previously issued invoices and partial billing need a different migration.</p>
      <button type="button" className="morf__btn" disabled={busy || !source.trim()} onClick={() => void run(async () => setPreview(await importer.preview(file())), 'Import preview ready. Reconcile it with the source export.')}>Preview import</button>
    </> : null}
    {preview ? <div className="extras__preview" role="region" aria-label="Business import preview">
      <h3>Reconcile with your source</h3><p>New customers: {preview.counts.customers} · New jobs: {preview.counts.jobs} · New extras: {preview.counts.extras} · Unchanged records: {preview.counts.skipped}</p>
      <p>Source extra total: <strong>{usd(preview.counts.amountCents)}</strong></p>
      {preview.conflicts.length ? <><h3>Needs your decision</h3><ul>{preview.conflicts.map((conflict, index) => <li key={`${conflict.row}-${conflict.field}-${index}`}>
        Row {conflict.row} · {conflict.field}: {conflict.reason}
        {conflict.identity && conflict.candidates ? <select aria-label={`Resolve import identity ${conflict.row} ${conflict.identity}`} value={choices[conflict.identity] ?? ''} disabled={busy} onChange={(event) => { const key = conflict.identity!; const value = event.target.value; setChoices((current) => ({ ...current, [key]: value })); setPreview(null); }}><option value="">Choose identity</option>{conflict.candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>Link existing: {candidate.label} · {candidate.id.slice(0, 8)}</option>)}<option value="new">Create a separate record</option></select> : null}
      </li>)}</ul><p>Resolve the source or identity choices, then preview again. Nothing has been imported.</p></> : <p>Counts, identities, and amounts are ready for your review. Acceptance evidence must still be established in Extras.</p>}
      <button type="button" className="morf__btn morf__btn--primary" disabled={busy || preview.conflicts.length > 0} onClick={() => void run(async () => {
        await importer.apply(file(), preview.reviewHash); setHistory(await importer.history()); setPreview(null); refresh();
      }, 'Import completed. Source identities and totals reconciled; customer acceptance still required.')}>Import reviewed records</button>
    </div> : null}
    <details><summary>Import history</summary>{historyError ? <p role="alert">{historyError}</p> : history.length ? <ul>{history.map((batch) => <li key={batch.id}>{batch.source} · {batch.file_name} · {batch.record_count} record bindings · Source total {usd(batch.amountCents)}<br /><time dateTime={new Date(batch.imported_at).toISOString()}>{new Date(batch.imported_at).toLocaleString()}</time> · File {batch.file_hash.slice(0, 12)}<br />Unbilled review: {batch.unbilled_review_reference}</li>)}</ul> : <p>No completed imports yet.</p>}</details>
  </section>;
}
