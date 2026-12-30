// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { draftFrom, readDraft, saveDraft } from '../src/workspace-product/v4/composer-helpers';

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

it('keeps an unsent message when SkimpCode is closed and opened again', () => {
  saveDraft('c1', 'half a thought');
  sessionStorage.clear(); // what quitting does
  expect(readDraft('c1')).toBe('half a thought');
  saveDraft('c1', '');
  expect(readDraft('c1')).toBe('');
  expect(localStorage.length).toBe(0);
});

it('says when the words were kept, only for words from before this launch', () => {
  saveDraft('c1', 'half a thought');
  expect(draftFrom('c1', Date.now() - 60_000)).toBe(''); // typed since this launch
  expect(draftFrom('c1', Date.now() + 60_000)).toMatch(/\d/); // the next launch
  localStorage.setItem('islx:draft:old', 'from a version that kept no time');
  expect(draftFrom('old', Date.now())).toBe('');
});
