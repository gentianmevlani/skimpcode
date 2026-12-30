// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The one selection. Whatever the owner points at (a screen, a workflow, a record, a rule, a service,
 * an element in the running app, a scan finding, a file) is the same kind of thing: a named piece of
 * the open project. Every view publishes what is clicked into this store and reads from it, so
 * choosing something anywhere is choosing it everywhere: the Inspector describes it, Scan narrows to
 * it, the map marks it, and Jargonaut is told about it with the words.
 *
 * Pure apart from the module-level store; the tests build their own with createSelectionStore.
 */
import { useSyncExternalStore } from 'react';

export type SelectionKind = 'screen' | 'workflow' | 'entity' | 'rule' | 'integration' | 'element' | 'finding' | 'file' | 'commit';

/** Which view the owner clicked it in. */
export type SelectionOrigin = 'build' | 'preview' | 'scan' | 'map' | 'footbar' | 'palette';

export interface Selection {
  readonly kind: SelectionKind;
  /** A contract clause id when it came from the contract, else a stable id for the thing. */
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  /** A repository-relative file this is, or lives in. */
  readonly path?: string;
  readonly line?: number;
  readonly origin: SelectionOrigin;
}

export const KIND_LABEL: Readonly<Record<SelectionKind, string>> = {
  screen: 'screen',
  workflow: 'workflow',
  entity: 'record',
  rule: 'rule',
  integration: 'service',
  element: 'element',
  finding: 'finding',
  file: 'file',
  commit: 'commit',
};

/** The kind a contract clause id names. */
export function kindOfClause(clauseId: string): SelectionKind {
  const head = clauseId.split(':')[0] ?? '';
  if (head === 'screen') return 'screen';
  if (head === 'workflow') return 'workflow';
  if (head === 'entity' || head === 'field') return 'entity';
  if (head === 'automation') return 'integration';
  return 'rule';
}

export function fromClause(clause: { clauseId: string; text: string; detail?: string | null }, origin: SelectionOrigin = 'build'): Selection {
  return { kind: kindOfClause(clause.clauseId), id: clause.clauseId, label: clause.text, ...(clause.detail ? { detail: clause.detail } : {}), origin };
}

export function fromRecord(name: string, label: string, origin: SelectionOrigin = 'build'): Selection {
  return { kind: 'entity', id: `entity:${name}`, label, origin };
}

export function fromElement(target: { id: string; label: string; kind: string; islRef?: string }): Selection {
  return { kind: 'element', id: target.islRef ?? target.id, label: target.label, detail: target.kind, origin: 'preview' };
}

export function fromFinding(finding: { id?: string; file: string; line?: number | null; rule?: string; message?: string; severity?: string }, origin: SelectionOrigin = 'scan'): Selection {
  const where = finding.line ? `${finding.file}:${finding.line}` : finding.file;
  return {
    kind: 'finding',
    id: finding.id ?? `finding:${where}:${finding.rule ?? ''}`,
    label: finding.message ?? finding.rule ?? where,
    detail: [finding.severity, where].filter(Boolean).join(' · '),
    path: finding.file,
    ...(finding.line ? { line: finding.line } : {}),
    origin,
  };
}

export function fromFile(path: string, origin: SelectionOrigin = 'map'): Selection {
  return { kind: 'file', id: `file:${path}`, label: path.split('/').pop() || path, detail: path, path, origin };
}

export function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.id === b.id;
}

/** The file a selection is, or lives in; what Scan narrows to and the map marks. */
export function selectionFile(sel: Selection | null): string | null {
  return sel?.path ?? null;
}

/** The words that go in front of what the owner types so Jargonaut knows what "this" is. */
export function selectionContext(sel: Selection | null): string {
  if (!sel) return '';
  const where = sel.path ? ` in ${sel.line ? `${sel.path}:${sel.line}` : sel.path}` : '';
  return `About the ${KIND_LABEL[sel.kind]} “${sel.label}” (${sel.id})${where}: `;
}

export interface SelectionStore {
  get(): Selection | null;
  set(next: Selection | null): void;
  /** A new project is a new world: the selection does not carry over. */
  setScope(scope: string | null): void;
  subscribe(listener: () => void): () => void;
}

export function createSelectionStore(): SelectionStore {
  let current: Selection | null = null;
  let scope: string | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  return {
    get: () => current,
    set(next) {
      if (sameSelection(current, next) && (current?.origin === next?.origin || next === null)) return;
      current = next;
      emit();
    },
    setScope(next) {
      if (next === scope) return;
      scope = next;
      if (current !== null) {
        current = null;
        emit();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const selectionStore = createSelectionStore();

export function useSelection(): Selection | null {
  return useSyncExternalStore(selectionStore.subscribe, selectionStore.get, selectionStore.get);
}
