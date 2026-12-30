import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { pageListening } from '../electron/page-listening';

const contents = () => new EventEmitter() as unknown as WebContents;

it('tells a listening page at once, also after a small frame inside it has loaded', () => {
  const page = pageListening(), home = contents(), go = vi.fn();
  page.heard(home);
  // What Home really does a moment after it opens: an embedded frame loads, and the page itself stays.
  home.emit('did-start-loading'); home.emit('did-frame-navigate'); home.emit('did-stop-loading');
  page.tell(home, go);
  expect(go).toHaveBeenCalledOnce();
});

it('keeps the request for a page that is still opening or was loaded again, and tells it once', () => {
  const page = pageListening(), home = contents(), first = vi.fn(), second = vi.fn();
  page.tell(home, first);
  expect(first).not.toHaveBeenCalled();
  page.heard(home); page.heard(home);
  expect(first).toHaveBeenCalledOnce();
  home.emit('did-navigate');
  page.tell(home, second);
  expect(second).not.toHaveBeenCalled();
  page.heard(home);
  expect(second).toHaveBeenCalledOnce();
});

it('does not take one window for another', () => {
  const page = pageListening(), old = contents(), next = contents(), go = vi.fn();
  page.heard(old);
  page.tell(next, go);
  old.emit('did-navigate');
  expect(go).not.toHaveBeenCalled();
  page.heard(next);
  expect(go).toHaveBeenCalledOnce();
});
