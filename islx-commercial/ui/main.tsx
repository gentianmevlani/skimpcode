import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/styles/app.css';
import './living-desktop.css';
import { installTooltips } from '../../src/tooltips';
import { followTypography } from '../../src/workspace-product/v4/use-theme-font';

// While an input method is choosing characters, its keys (Enter, Escape, arrows) belong to it and not to the app.
window.addEventListener('keydown', (e) => { if (e.isComposing) e.stopPropagation(); }, true);

// The small windows should paint without booting the IDE, opening a workspace
// connection, or loading the editor and its supporting libraries.
async function mount() {
  followTypography(document.documentElement);
  const surface = new URLSearchParams(window.location.search).get('surface');
  const App = surface === 'desktop-home' ? (await import('./DesktopHome')).DesktopHome
    : surface === 'desk-layer' ? (await import('./DeskLayer')).DeskLayer
    : (await import('./LivingDesktopApp')).LivingDesktopApp;
  installTooltips();
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}

void mount();
