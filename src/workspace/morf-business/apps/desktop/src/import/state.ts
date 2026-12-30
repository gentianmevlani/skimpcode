/** Whether the import panel is up. Its own file, so anything can open it without loading the panel. */
import { createStore } from '../widget-runtime/registry';

export const importPanel = createStore<{ readonly open: boolean }>({ open: false });
export const openImport = (): void => importPanel.set({ open: true });
export const closeImport = (): void => importPanel.set({ open: false });
