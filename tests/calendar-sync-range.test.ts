// @vitest-environment happy-dom
/**
 * The day beside the month keeps its events when the month changes (owner testing, 2026-12-16: Christmas Eve picked, then
 * January shown, read "Nothing scheduled"). The cards read from the picked day too, and a calendar added on one card
 * reaches the others at once.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CalendarWidget } from '../src/workspace-product/v4/home/CalendarWidget';
import { CalendarAgendaWidget } from '../src/workspace-product/v4/home/CalendarVariants';
import { calendarView, invoke } from '../src/workspace-product/v4/home/widget-shims';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root; let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); delete (window as { wholestackCalendar?: unknown }).wholestackCalendar; void invoke('calendar', 'today', null); });
const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

it('reads from the picked day when another month is shown', async () => {
  const events = vi.fn(async () => ({ events: [], failed: {} }));
  (window as { wholestackCalendar?: unknown }).wholestackCalendar = { list: vi.fn(async () => [{ id: 'g', label: 'H', host: 'x' }]), events, add: vi.fn(), remove: vi.fn() };
  const now = new Date();
  const picked = new Date(now.getFullYear(), now.getMonth(), 24);
  act(() => root.render(createElement(CalendarWidget, { size: 'lg' })));
  await act(async () => { await invoke('calendar', 'pickDay', { date: `${picked.getFullYear()}-${String(picked.getMonth() + 1).padStart(2, '0')}-24` }); });
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  await act(async () => { await invoke('calendar', 'showMonth', { year: next.getFullYear(), month: next.getMonth() }); });
  await settle();
  expect(calendarView.get().month).toBe(next.getMonth());
  const [fromIso, days] = events.mock.calls.at(-1)! as unknown as [string, number];
  const from = new Date(fromIso);
  expect(from.getTime()).toBeLessThanOrEqual(picked.getTime());
  expect(from.getTime() + days * 86_400_000).toBeGreaterThan(picked.getTime());
});

it('a calendar added on one card reloads the others', async () => {
  const list = vi.fn(async () => []);
  (window as { wholestackCalendar?: unknown }).wholestackCalendar = { list, events: vi.fn(async () => ({ events: [], failed: {} })), add: vi.fn(), remove: vi.fn() };
  act(() => root.render(createElement('div', null, createElement(CalendarWidget, { size: 'lg' }), createElement(CalendarAgendaWidget))));
  await settle();
  const before = list.mock.calls.length;
  await act(async () => { window.dispatchEvent(new Event('skimpcode:calendar-feeds-changed')); });
  await settle();
  expect(list.mock.calls.length).toBe(before + 2);
});
