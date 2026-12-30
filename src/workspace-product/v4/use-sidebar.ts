import { useEffect, useRef, useState } from 'react';

const key = 'skimpcode.workspace.sidebar';
const minimum = 960;

// Observe the actual workspace width, including user text scaling and window tiling.
// A temporary narrow window must never overwrite the user's saved choice.
export function useSidebar() {
  const shell = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(window.innerWidth);
  const [preference, setPreference] = useState(() => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  useEffect(() => {
    if (!shell.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(shell.current);
    return () => observer.disconnect();
  }, []);
  const compact = width < minimum;
  const collapsed = compact || (preference ? preference === 'icons' : width < 1180);
  const toggle = () => {
    if (compact) return;
    const next = collapsed ? 'labels' : 'icons';
    setPreference(next);
    try { localStorage.setItem(key, next); } catch { /* Keep the in-memory choice. */ }
  };
  return { shell, width, compact, collapsed, toggle };
}
