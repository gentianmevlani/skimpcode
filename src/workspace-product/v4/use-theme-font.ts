import { useSyncExternalStore } from 'react';
import { FONT_EVENT, FONT_SIZE, homeFontChosen, homeFontStack, loadFontSize, loadHomeFont } from '../../workspace/morf/apps/desktop/src/lib/home-font';

function subscribe(sync: () => void) {
  window.addEventListener(FONT_EVENT, sync);
  window.addEventListener('storage', sync);
  return () => {
    window.removeEventListener(FONT_EVENT, sync);
    window.removeEventListener('storage', sync);
  };
}

// An explicit choice of SF Pro and the unconfigured fallback have the same font ID.
const readChoice = () => homeFontChosen() ? loadHomeFont() : null;

/** The face the person picked, or null while each theme uses its own. */
export const useFontChoice = () => useSyncExternalStore(subscribe, readChoice);
export const useFontSize = () => useSyncExternalStore(subscribe, () => loadFontSize());

const GEIST = "'Geist', system-ui, sans-serif";

/** Puts the picked face and size on a page's root, for the windows outside the workspace: the notch, desktop, captions and cursors. */
export function followTypography(root: HTMLElement): () => void {
  const sync = () => {
    const choice = readChoice();
    for (const name of ['--app-font', '--font-sans', '--font-display']) {
      if (choice) root.style.setProperty(name, homeFontStack(choice) ?? GEIST); else root.style.removeProperty(name);
    }
    root.style.setProperty('--app-zoom', String(loadFontSize() / FONT_SIZE.default));
  };
  sync();
  return subscribe(sync);
}

export function useThemeFont(theme?: string) {
  const choice = useFontChoice();
  const fontStack = !choice && theme === 'blueprint'
    ? "'Barlow Semi Condensed', Geist, system-ui, sans-serif"
    : homeFontStack(choice ?? loadHomeFont()) ?? 'Geist, system-ui, sans-serif';
  return { themeType: choice === null, fontStack };
}
