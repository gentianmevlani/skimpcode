import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the Dock icon: no window may turn the app into one without it', () => {
  for (const file of ['desktop-main.ts']) {
    const source = readFileSync(new URL(`../islx-commercial/surfaces/${file}`, import.meta.url), 'utf8');
    const calls = source.match(/setVisibleOnAllWorkspaces\(true.*/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((call) => !call.includes('skipTransformProcessType: true'))).toEqual([]);
  }
});
