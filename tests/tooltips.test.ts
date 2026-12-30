// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { installTooltips, splitShortcut, tipTarget } from '../src/tooltips';

describe('tooltip shortcut split', () => {
  it('draws a trailing shortcut as a key and leaves other parentheses alone', () => {
    expect(splitShortcut('Search (⌘K)')).toEqual({ text: 'Search', key: '⌘K' });
    expect(splitShortcut('Toggle terminal (Ctrl+`)')).toEqual({ text: 'Toggle terminal', key: 'Ctrl+`' });
    expect(splitShortcut('Commit (local only)')).toEqual({ text: 'Commit (local only)', key: null });
    expect(splitShortcut('Open a folder')).toEqual({ text: 'Open a folder', key: null });
  });

  it('opts out of custom tooltips when an element or any ancestor sets data-tip-off', () => {
    document.body.innerHTML = '<div data-tip-off><input title="Keep native tooltip" /></div><button title="Show tip">Go</button>';
    const input = document.querySelector('input')!;
    const button = document.querySelector('button')!;
    expect(tipTarget(input, document.body)).toBeNull();
    expect(tipTarget(button, document.body)).toBe(button);
  });
});

it('shows on focus only for someone moving with the keyboard, not when a closing dialog gives the focus back', async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<button aria-label="Account"></button>';
  const button = document.querySelector('button')!;
  const matches = button.matches.bind(button);
  button.matches = (selector: string) => selector === ':focus-visible' || matches(selector);
  const shown = vi.fn();
  HTMLElement.prototype.showPopover = shown;
  HTMLElement.prototype.hidePopover = vi.fn();
  installTooltips(document);
  const press = (key: string) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  press('Escape');
  button.focus();
  vi.runAllTimers();
  expect(shown).not.toHaveBeenCalled();
  button.blur();
  press('Tab');
  button.focus();
  vi.runAllTimers();
  expect(shown).toHaveBeenCalledOnce();
  vi.useRealTimers();
});
