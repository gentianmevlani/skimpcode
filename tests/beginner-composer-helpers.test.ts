import { describe, expect, it } from 'vitest';
import { draftFrom, extractFileRefs, failureSpan, smartPaste } from '../src/workspace-product/v4/composer-helpers';
import { expandSlashCommand } from '../src/workspace-product/v4/slash-expand';

describe('Beginner composer ergonomics: expandSlashCommand', () => {
  const cmds = [
    { name: 'review', body: 'Review $ARGUMENTS carefully.' },
    { name: 'fix', body: 'Fix $1 in $2 (budget under $10).' },
    { name: 'Summary', body: 'Summarize $ARGUMENTS.' },
  ];

  it('never double-expands $1..$9 or mangles $&/$$ inside user arguments', () => {
    expect(expandSlashCommand('/review fix the $10 price tag and $& regex with $$5', cmds)).toBe(
      'Review fix the $10 price tag and $& regex with $$5 carefully.',
    );
  });

  it('supports quoted multi-word positional args and leaves literal $10 in the command body intact', () => {
    expect(expandSlashCommand('/fix "login button" src/header.tsx', cmds)).toBe(
      'Fix login button in src/header.tsx (budget under $10).',
    );
    expect(expandSlashCommand("/fix 'dark mode' theme.css", cmds)).toBe(
      'Fix dark mode in theme.css (budget under $10).',
    );
  });

  it('matches mixed-case command definitions case-insensitively', () => {
    expect(expandSlashCommand('/summary this file', cmds)).toBe('Summarize this file.');
  });
});

describe('Beginner composer ergonomics: smartPaste & extractFileRefs', () => {
  it('preserves Next.js App Router bracket and route-group segments instead of truncating to route.ts', () => {
    const trace = [
      'Error: Failed to load item',
      '    at GET (/repo/app/api/items/[id]/route.ts:42:9)',
      '    at Page (/repo/app/(marketing)/pricing/page.tsx:18:5)',
      '    at CatchAll (/repo/app/docs/[...slug]/page.tsx:7:1)',
    ].join('\n');
    expect(extractFileRefs(trace, '/repo').refs).toEqual([
      'app/api/items/[id]/route.ts:42',
      'app/(marketing)/pricing/page.tsx:18',
      'app/docs/[...slug]/page.tsx:7',
    ]);
  });

  it('parses Python tracebacks (File "...", line N) and picks the trailing exception as the header', () => {
    const pyTrace = [
      'Traceback (most recent call last):',
      '  File "/repo/app/main.py", line 42, in handle',
      '    return parse(data)',
      '  File "/repo/.venv/lib/python3.12/site-packages/httpx/client.py", line 99, in send',
      '    raise RuntimeError("boom")',
      '  File "src/utils.py", line 18, in parse',
      '    raise ValueError("bad input")',
      'ValueError: bad input',
    ].join('\n');
    const extracted = extractFileRefs(pyTrace, '/repo');
    expect(extracted.refs).toEqual(['app/main.py:42', 'src/utils.py:18']);
    expect(extracted.header).toBe('ValueError: bad input');
    expect(smartPaste(pyTrace, '/repo')).toBe('ValueError: bad input @app/main.py:42 @src/utils.py:18 ');
  });

  it('drops external http(s) URLs while keeping file:// URLs and modern web extensions', () => {
    const trace = [
      'SyntaxError: Unexpected token',
      '    at load (https://cdn.example.com/assets/bundle.js:1:234)',
      '    at escape (src/../../etc/passwd.ts:4:1)',
      '    at render (file:///repo/src/App.svelte:14:2)',
      '    at style (/repo/styles/theme.scss:8:1)',
      '    at page (/repo/public/index.html:22:4)',
    ].join('\n');
    expect(extractFileRefs(trace, '/repo').refs).toEqual([
      'src/App.svelte:14',
      'styles/theme.scss:8',
      'public/index.html:22',
    ]);
  });
});

describe('Beginner composer ergonomics: failureSpan & draftFrom', () => {
  it('recognizes common JS/Python runtime errors and uses the Python exception line as title', () => {
    const pyOut = [
      'Running script...',
      'Traceback (most recent call last):',
      '  File "app.py", line 12, in <module>',
      '    import pandas',
      "ModuleNotFoundError: No module named 'pandas'",
    ];
    const pySpan = failureSpan(pyOut);
    expect(pySpan.title).toBe("ModuleNotFoundError: No module named 'pandas'");

    const jsOut = [
      'starting dev server',
      'compiling...',
      'ready',
      'ReferenceError: count is not defined',
      '    at Counter (src/Counter.tsx:10:5)',
    ];
    const jsSpan = failureSpan(jsOut);
    expect(jsSpan.title).toBe('ReferenceError: count is not defined');
    expect(jsSpan.log).toContain('ReferenceError: count is not defined');
  });

  it('returns empty string for undefined conversationId in draftFrom', () => {
    expect(draftFrom(undefined)).toBe('');
  });
});
