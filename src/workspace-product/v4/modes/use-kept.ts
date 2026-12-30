import { useCallback, useState } from 'react';

/** State kept on this Mac. Anything unreadable, or of another shape, is the fallback. */
export function useKept<T extends object>(key: string, fallback: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (Array.isArray(fallback)) return Array.isArray(raw) ? raw as T : fallback;
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...fallback, ...raw } : fallback;
    } catch { return fallback; }
  });
  return [value, useCallback((next: T) => {
    setValue(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Kept for this visit. */ }
  }, [key])];
}
