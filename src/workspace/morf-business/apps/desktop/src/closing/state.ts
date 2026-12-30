/**
 * Whether the closing panel is up, and the words that opened it (a day report said in one go is read straight in). Its
 * own file, so anything can open it without loading the panel.
 */
import { createStore } from '../widget-runtime/registry';

export const closingPanel = createStore<{ readonly open: boolean; readonly words: string }>({ open: false, words: '' });
export const openClosing = (words = ''): void => closingPanel.set({ open: true, words });
export const closeClosing = (): void => closingPanel.set({ open: false, words: '' });
