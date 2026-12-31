import { ArrowUpRight, FileCode2 } from 'lucide-react';
import type { CodeInspection } from '../workspaceClient';

export function InspectionAnswer({
  inspection,
  openFile,
}: {
  inspection: CodeInspection;
  openFile: (path: string, line?: number) => void;
}) {
  const { callers, baselineErrors } = inspection;
  const { symbol, mode, declaration, calls, files, total, truncated } = callers;
  const noun = mode === 'references' ? 'reference' : 'direct call';
  const heading =
    mode === 'definition'
      ? 'Definition of '
      : mode === 'affected-tests'
        ? files + ' test file' + (files === 1 ? '' : 's') + ' referencing '
        : total + ' ' + noun + (total === 1 ? '' : 's') + ' to ';
  function location({ path, line, column }: typeof declaration, label: string, key: string) {
    const address = path + ':' + line + ':' + column;
    return (
      <button
        type="button"
        key={key}
        className="inspection-file"
        title={'Open ' + address}
        onClick={() => openFile(path, line)}
      >
        <FileCode2 size={15} aria-hidden="true" />
        <span className="inspection-path">
          {path}
          <span>
            :{line}:{column}
          </span>
        </span>
        <span className="inspection-context">{label}</span>
        <ArrowUpRight size={14} aria-hidden="true" />
      </button>
    );
  }
  return (
    <section className="inspection-answer" aria-label="Local TypeScript results">
      <p>
        {heading}
        <code>{symbol}</code>
      </p>
      <div className="inspection-list">
        {location(declaration, 'Definition', `decl:${declaration.path}:${declaration.line}:${declaration.column}`)}
        {calls.slice(0, 4).map((c, i) => location(c, c.caller || '', `call:${i}:${c.path}:${c.line}:${c.column}`))}
        {calls.length > 4 && (
          <details>
            <summary>
              Show {calls.length - 4} more {calls.length === 5 ? 'location' : 'locations'}
            </summary>
            {calls.slice(4).map((c, i) => location(c, c.caller || '', `call:${i + 4}:${c.path}:${c.line}:${c.column}`))}
          </details>
        )}
      </div>
      {truncated && (
        <p className="inspection-note">
          Showing the first {calls.length} of {total} locations.
        </p>
      )}
      {baselineErrors > 0 && (
        <p className="inspection-warning">
          {baselineErrors} existing TypeScript {baselineErrors === 1 ? 'error' : 'errors'}. Results may be
          incomplete.
        </p>
      )}
      {mode !== 'definition' && (
        <p className="inspection-note">
          {mode === 'affected-tests'
            ? 'Direct references only. Indirect coverage and custom test names can be missed.'
            : mode === 'references'
              ? 'Excludes imports, re-exports and dynamic access.'
              : 'Resolved calls only. Dynamic calls and callbacks can be missed.'}
        </p>
      )}
    </section>
  );
}
