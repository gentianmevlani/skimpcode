/**
 * Intelligence Efficiency Ledger persistence (`electron/intelligence-efficiency-store.ts`).
 *
 * Append-only JSONL under `<stateRoot>/intelligence-efficiency/ledger.jsonl`.
 * One `TaskRecord` per verified coding task + `EfficiencyOperation` per operation.
 * Nothing here invents numbers; unknown fields stay `null`. Exported reports are
 * rendered from `summarizeIntelligenceEfficiency` (shared, pure) and never claim a
 * subscription multiplier unless `claimStatus === 'measured'`.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  efficiencyReportToCsv,
  efficiencyReportToMarkdown,
  splitLedgerRecords,
  summarizeIntelligenceEfficiency,
  type EfficiencyFilters,
  type EfficiencyOperation,
  type IntelligenceEfficiencyReport,
  type LedgerRecord,
  type TaskRecord,
  INTELLIGENCE_EFFICIENCY_SCHEMA,
} from '../shared/intelligence-efficiency-ledger.js';

export function intelligenceEfficiencyDir(stateRoot: string): string {
  return join(stateRoot, 'intelligence-efficiency');
}

export function intelligenceEfficiencyLedgerPath(stateRoot: string): string {
  return join(intelligenceEfficiencyDir(stateRoot), 'ledger.jsonl');
}

function validRecord(raw: unknown): raw is LedgerRecord {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  if (r.schema !== INTELLIGENCE_EFFICIENCY_SCHEMA) return false;
  if (r.kind === 'task') return typeof r.taskId === 'string' && typeof r.endedAt === 'string';
  return typeof r.operationId === 'string' && typeof r.operationType === 'string';
}

export function readIntelligenceEfficiencyRecords(stateRoot: string, opts: { readonly limit?: number } = {}): LedgerRecord[] {
  const path = intelligenceEfficiencyLedgerPath(stateRoot);
  if (!existsSync(path)) return [];
  const records: LedgerRecord[] = [];
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (validRecord(parsed)) records.push(parsed);
    } catch { /* a line still being written / corrupt line is skipped, never invented */ }
  }
  if (opts.limit && records.length > opts.limit) return records.slice(-opts.limit);
  return records;
}

export function appendIntelligenceEfficiencyRecords(stateRoot: string, records: readonly LedgerRecord[]): number {
  if (records.length === 0) return 0;
  const valid = records.filter(validRecord);
  if (valid.length === 0) return 0;
  const path = intelligenceEfficiencyLedgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let payload = '';
  for (const r of valid) payload += JSON.stringify(r) + '\n';
  appendFileSync(path, payload, { mode: 0o600 });
  return valid.length;
}

export function appendTaskRecord(stateRoot: string, task: TaskRecord, operations: readonly EfficiencyOperation[] = []): void {
  appendIntelligenceEfficiencyRecords(stateRoot, [task, ...operations]);
}

export interface IntelligenceEfficiencyReportOptions {
  readonly filters?: EfficiencyFilters;
  readonly periodStart?: string | null;
  readonly periodEnd?: string | null;
  readonly minVerifiedTasks?: number;
  readonly timePeriod?: 'day' | 'week' | 'month';
}

export function buildIntelligenceEfficiencyReport(stateRoot: string, opts: IntelligenceEfficiencyReportOptions = {}): IntelligenceEfficiencyReport {
  const records = readIntelligenceEfficiencyRecords(stateRoot);
  return summarizeIntelligenceEfficiency(records, {
    filters: opts.filters ?? {},
    minVerifiedTasks: opts.minVerifiedTasks ?? 1,
    periodStart: opts.periodStart ?? opts.filters?.periodStart ?? null,
    periodEnd: opts.periodEnd ?? opts.filters?.periodEnd ?? null,
    timePeriod: opts.timePeriod ?? 'day',
  });
}

export type IntelligenceEfficiencyExportFormat = 'json' | 'csv' | 'markdown';

export function renderIntelligenceEfficiencyExport(report: IntelligenceEfficiencyReport, format: IntelligenceEfficiencyExportFormat): { filename: string; mime: string; content: string } {
  const stamp = report.generatedAt.slice(0, 19).replace(/[:T]/g, '-');
  if (format === 'csv') {
    return { filename: `intelligence-efficiency-${stamp}.csv`, mime: 'text/csv', content: efficiencyReportToCsv(report) };
  }
  if (format === 'markdown') {
    return { filename: `intelligence-efficiency-${stamp}.md`, mime: 'text/markdown', content: efficiencyReportToMarkdown(report) };
  }
  return { filename: `intelligence-efficiency-${stamp}.json`, mime: 'application/json', content: JSON.stringify(report, null, 2) + '\n' };
}

/** Write an export to `targetPath`. Returns bytes written. */
export function exportIntelligenceEfficiencyReport(stateRoot: string, targetPath: string, format: IntelligenceEfficiencyExportFormat, opts: IntelligenceEfficiencyReportOptions = {}): number {
  const report = buildIntelligenceEfficiencyReport(stateRoot, opts);
  const rendered = renderIntelligenceEfficiencyExport(report, format);
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, rendered.content, { mode: 0o600 });
  return Buffer.byteLength(rendered.content);
}

export function tasksForTaskIds(stateRoot: string, taskIds: readonly string[]): TaskRecord[] {
  const wanted = new Set(taskIds);
  const { tasks } = splitLedgerRecords(readIntelligenceEfficiencyRecords(stateRoot));
  return tasks.filter((t) => wanted.has(t.taskId));
}
