// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { focusComposer } from '../src/workspace-product/v4/focus-composer';

const pane = (id: string) => `<div class="chat-pane-slot" id="${id}"><div class="composer"><textarea></textarea></div></div>`;
const frames = (n: number) => { for (let i = 0; i < n; i++) vi.advanceTimersToNextFrame(); };
const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`#${id} textarea`);

beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = `<button>Menu</button><div class="v4-work-host">${pane('old')}</div>`; });
afterEach(() => vi.useRealTimers());

it('keeps the caret when the box of the conversation before is replaced a few frames later', () => {
  focusComposer();
  frames(1);
  expect(document.activeElement).toBe(box('old'));
  document.querySelector('.v4-work-host')!.innerHTML = pane('new');
  frames(2);
  expect(document.activeElement).toBe(box('new'));
});

it('waits for a box that is not there yet', () => {
  document.querySelector('.v4-work-host')!.innerHTML = '';
  document.querySelector('button')!.focus();
  focusComposer();
  frames(3);
  document.querySelector('.v4-work-host')!.innerHTML = pane('new');
  frames(1);
  expect(document.activeElement).toBe(box('new'));
});

it('does not take the caret back from something the user went to', () => {
  focusComposer();
  frames(1);
  document.querySelector('button')!.focus();
  frames(5);
  expect(document.activeElement).toBe(document.querySelector('button'));
});
