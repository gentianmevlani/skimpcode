import { describe, expect, it } from 'vitest';
import { MAX_PANES, addPane, closePane, dropOnPane, paneGrid, settlePanes } from '../src/workspace-product/v4/chat-panes';

const live = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g']);

describe('chat panes', () => {
  it('keeps the active conversation on screen, in the slot last focused', () => {
    expect(settlePanes([], 'a', live, 0)).toEqual(['a']);
    expect(settlePanes(['a', 'b'], 'b', live, 0)).toEqual(['a', 'b']);
    expect(settlePanes(['a', 'b', 'c'], 'e', live, 1)).toEqual(['a', 'e', 'c']);
    expect(settlePanes(['a', 'b'], 'e', live, 9)).toEqual(['a', 'e']);
  });

  it('drops conversations that are gone, duplicates and anything past six', () => {
    expect(settlePanes(['a', 'x', 'a', 'b'], 'a', live, 0)).toEqual(['a', 'b']);
    expect(settlePanes(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'a', live, 0)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(settlePanes(['x'], 'b', live, 0)).toEqual(['b']);
    // The focused pane's conversation was archived: the next one opened takes that pane, not another.
    expect(settlePanes(['a', 'x'], 'e', live, 1)).toEqual(['a', 'e']);
  });

  it('keeps six, and prefers threads that still exist when a saved layout is longer', () => {
    expect(MAX_PANES).toBe(6);
    expect(settlePanes(['a', 'b', 'c', 'd', 'e', 'f'], 'f', live, 0)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(settlePanes(['a', 'x', 'b', 'c', 'd', 'e', 'f'], 'f', live, 0)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('leaves the neighbours alone while the focused pane closes (no active conversation yet)', () => {
    expect(settlePanes(['a', 'c'], null, live, 1)).toEqual(['a', 'c']);
  });

  it('a drop on a pane replaces it, or swaps when the conversation is already shown', () => {
    expect(dropOnPane(['a', 'b'], 'e', 1)).toEqual(['a', 'e']);
    expect(dropOnPane(['a', 'b'], 'b', 0)).toEqual(['b', 'a']);
    expect(dropOnPane(['a', 'b'], 'c', 2)).toEqual(['a', 'b']);
    expect(dropOnPane(['a', 'b'], 'a', 0)).toEqual(['a', 'b']);
  });

  it('adds up to six, moving a shown conversation to the end', () => {
    expect(addPane(['a'], 'b')).toEqual(['a', 'b']);
    expect(addPane(['a', 'b'], 'a')).toEqual(['b', 'a']);
    const six = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(addPane(six.slice(0, 5), 'f')).toEqual(six);
    expect(addPane(six, 'g')).toEqual(six);
  });

  it('never closes the last pane', () => {
    expect(closePane(['a', 'b'], 'a')).toEqual(['b']);
    expect(closePane(['a'], 'a')).toEqual(['a']);
  });

  /** The columns as lists of pane indexes, top to bottom. */
  const columns = (n: number, width: number) => {
    const grid = paneGrid(n, width);
    return Array.from({ length: grid.cols }, (_, col) => grid.spots.flatMap((s, i) => (s.col === col ? [i] : [])));
  };

  it('uses full-height columns while they fit', () => {
    expect(columns(1, 1200)).toEqual([[0]]);
    expect(columns(2, 500)).toEqual([[0], [1]]);
    expect(columns(6, 2100)).toEqual([[0], [1], [2], [3], [4], [5]]);
    expect(paneGrid(6, 2100).rows).toBe(1);
  });

  it('stacks only what does not fit, from the right', () => {
    expect(columns(6, 1770)).toEqual([[0], [1], [2], [3], [4, 5]]);
    expect(columns(3, 968)).toEqual([[0], [1, 2]]);
    expect(columns(6, 1208)).toEqual([[0, 1], [2, 3], [4, 5]]);
    expect(columns(6, 300)).toEqual([[0, 1], [2, 3], [4, 5]]);
  });

  it('fills the grid with no holes at any size', () => {
    for (let n = 1; n <= MAX_PANES; n++) for (let w = 200; w < 3000; w += 50) {
      const { cols, rows, spots } = paneGrid(n, w);
      expect(spots).toHaveLength(n);
      expect(spots.reduce((area, s) => area + s.span, 0)).toBe(cols * rows);
    }
  });
});
