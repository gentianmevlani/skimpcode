import { useEffect, useState } from 'react';
import type { BusinessRecovery } from '../../data/business-backup';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import type { LocalSchemaStatus } from '../../data/local-store-schema';
import type { ExtrasRun } from './ExtrasToolView';
import type { BusinessImport } from '../../data/business-import';
import { BusinessImportView } from './BusinessImportView';

type RestorePreview = Awaited<ReturnType<BusinessRecovery['previewRestore']>>;

/** Data-only exports and reviewed recovery, available without a model or outside service. */
export function BusinessDataView({ recovery, importer, busy, run }: { recovery: BusinessRecovery; importer: BusinessImport; busy: boolean; run: ExtrasRun }) {
  const [file, setFile] = useState<{ name: string; text: string; preview: RestorePreview } | null>(null);
  const refresh = useRefreshStore();
  const store = useLocalStore();
  const revision = useStoreRevision();
  const [schema, setSchema] = useState<LocalSchemaStatus | null>(null);
  const [schemaError, setSchemaError] = useState('');
  const [deliveryHolds, setDeliveryHolds] = useState(0);
  useEffect(() => {
    let live = true; setSchema(store?.schemaStatus ?? null); setSchemaError('');
    if (store?.schemaHealth) void store.schemaHealth().then((status) => { if (live) setSchema(status); }, (error) => { if (live) setSchemaError(error instanceof Error ? error.message : String(error)); });
    return () => { live = false; };
  }, [store, revision]);
  return <section className="extras" aria-label="Business data and recovery">
    <header className="extras__header"><div><p className="extras__eyebrow">Your business</p><h1>Data & recovery</h1><p>Keep a portable copy of your records, tools, accepted rules, and history.</p></div></header>
    {schema || schemaError ? <section className="extras__panel" aria-label="Saved data checks"><h2>Saved data checks</h2>
      {schemaError ? <p role="alert">{schemaError}</p> : schema?.backfill.length ? <>
        <p role="status">Some existing records need values for newly required fields. Supply the real values in those records; SkimpCode has left them unresolved.</p>
        <ul>{schema.backfill.map((field) => <li key={`${field.table}.${field.column}`}>{field.table.replaceAll('_', ' ')} · {field.column.replaceAll('_', ' ')}: {field.missing} records need a value</li>)}</ul>
      </> : <p>No unresolved required fields found in saved records.</p>}
      {schema?.retained.length ? <p>Earlier fields remain preserved in your saved data.</p> : null}
    </section> : null}
    <BusinessImportView importer={importer} busy={busy} run={run} />
    <section className="extras__panel"><h2>Back up this business</h2>
      <p>Download all supported business records and their relationships, including saved drafts, customer evidence, and unresolved work. Store this file somewhere you control.</p>
      <p className="extras__quiet">Local backup · JSON · Up to 25 MB and 100,000 records · Contains business data in readable form</p>
      <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void run(async () => {
        const backup = await recovery.exportBackup();
        const url = URL.createObjectURL(new Blob([backup.text], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = `morf-business-backup-${new Date().toISOString().slice(0, 10)}.json`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, 'Business backup prepared for download.')}>Download business backup</button>
    </section>
    <section className="extras__panel"><h2>Restore an empty business</h2>
      <p>Choose a SkimpCode backup from this business. Review its record counts before restoring. Existing records prevent restoration; nothing is overwritten.</p>
      {deliveryHolds > 0 ? <p role="status">{deliveryHolds} restored customer updates need delivery review in Jobs. Check what was sent after this backup before authorizing another message.</p> : null}
      <label>Business backup file<input aria-label="Business backup file" type="file" accept="application/json,.json" disabled={busy} onChange={(event) => {
        const selected = event.target.files?.[0]; setFile(null); event.target.value = '';
        if (!selected) return;
        void run(async () => {
          if (selected.size > 25 * 1024 * 1024) throw new Error('Choose a business backup no larger than 25 MB.');
          const text = await selected.text();
          const preview = await recovery.previewRestore(text);
          setFile({ name: selected.name, text, preview });
        }, 'Backup checked. Review the records before restoring.');
      }} /></label>
      {file ? <div role="region" aria-label="Business restore preview" className="extras__preview">
        <h3>{file.name}</h3><p>{file.preview.summary.records} records · Exported <time dateTime={file.preview.createdAt}>{new Date(file.preview.createdAt).toLocaleString()}</time></p>
        <ul>{file.preview.summary.tables.filter((table) => table.count).map((table) => <li key={table.name}>{table.name.replaceAll('_', ' ')}: {table.count}</li>)}</ul>
        <p className="extras__quiet">Checksum checked for file integrity. This does not establish who created the backup.</p>
        <div className="extras__actions"><button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void (async () => {
          if (await run(async () => { const restored = await recovery.restore(file.text, file.preview.checksum); setDeliveryHolds(restored.deliveryHolds); refresh(); }, 'Business restored. Records, tools, rules, and history reconciled with the backup.')) setFile(null);
        })()}>Restore into this empty business</button><button type="button" className="morf__btn" disabled={busy} onClick={() => setFile(null)}>Cancel restore</button></div>
      </div> : null}
    </section>
  </section>;
}
