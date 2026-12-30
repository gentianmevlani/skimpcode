import { expect, it } from 'vitest';
import type { ConversationThread } from '../src/workspace-product/workspaceClient';
import { DEFAULT_RAIL_FILTERS, filterThreads, groupThreads, railFiltersActive, type RailFilters } from '../src/workspace-product/v4/projects';

const now = new Date(2026, 11, 10, 9, 0);
const at = (d: number, h = 0) => new Date(2026, 11, d, h).toISOString();
const t = (id: string, updatedAt: string, extra: Partial<ConversationThread> = {}) =>
  ({ conversationId: id, updatedAt, projectRoot: '/p/a', archivedAt: null, isWorking: false, ...extra }) as unknown as ConversationThread;
const threads = [
  t('today', at(10, 0)),
  t('yesterday', at(9, 23)),
  t('week', at(3, 9)), // exactly 7 days before now
  t('old', at(1)),
  t('working', at(10, 8), { isWorking: true }),
  t('archived', at(10, 1), { archivedAt: at(10, 2) }),
  t('other', at(10, 3), { projectRoot: '/p/b' }),
  t('legacy', at(10, 4), { projectRoot: '' }),
];
const ids = (f: Partial<RailFilters>) => filterThreads(threads, { ...DEFAULT_RAIL_FILTERS, ...f }, now, '/p/a').map((c) => c.conversationId);

it('filters the rail by date, status and folder, newest first', () => {
  expect(ids({})).toEqual(['working', 'legacy', 'today', 'yesterday', 'week', 'old']);
  expect(ids({ date: 'today' })).toEqual(['working', 'legacy', 'today']);
  expect(ids({ date: '7d' })).toEqual(['working', 'legacy', 'today', 'yesterday', 'week']);
  expect(ids({ status: 'working' })).toEqual(['working']);
  expect(ids({ status: 'archived' })).toEqual(['archived']);
  expect(ids({ scope: 'all', date: 'today' })).toEqual(['working', 'legacy', 'other', 'today']);
  expect(ids({ scope: 'all', folder: '/p/b' })).toEqual(['other']);
  expect(railFiltersActive(DEFAULT_RAIL_FILTERS)).toBe(false);
  expect(railFiltersActive({ ...DEFAULT_RAIL_FILTERS, date: '30d' })).toBe(true);
});

it('groups the rail by what needs you, what is working and when the rest was last touched', () => {
  const list = [t('asks', at(1), { isWorking: true }), t('works', at(2), { isWorking: true }), t('today', at(10, 0)), t('yesterday', at(9, 23)), t('week', at(4, 0)), t('old', at(3, 23))]
    .map((c) => ({ ...c, pendingQueue: [], turns: [] }));
  expect(groupThreads(list, new Set(['asks']), now).map(([name, of]) => [name, of.map((c) => c.conversationId)])).toEqual([
    ['Needs you', ['asks']], ['Working', ['works']], ['Today', ['today']], ['Yesterday', ['yesterday']], ['Last 7 days', ['week']], ['Older', ['old']],
  ]);
  expect(groupThreads([], new Set(), now)).toEqual([]);
});
