import { useEffect, useState, type ReactNode } from 'react';
import { cx } from '@/cx';

/** Stays at the top. Clear over the first screen, then takes the look's floating surface once content slides under it. */
export function GlassHeader({ children }: { children: ReactNode }) {
  const [over, setOver] = useState(false);

  useEffect(() => {
    const check = () => setOver(window.scrollY > 8);
    check();
    window.addEventListener('scroll', check, { passive: true });
    return () => window.removeEventListener('scroll', check);
  }, []);

  return (
    <header className="sticky top-0 z-30">
      <a href="#main" className="absolute top-2 left-gutter z-10 inline-flex min-h-touch -translate-y-24 items-center bg-accent px-4 text-small font-semibold text-accent-text focus:translate-y-0">
        Skip to the content
      </a>
      <div aria-hidden className={cx('absolute inset-0 bg-float shadow-float backdrop-blur-float transition-opacity duration-base', !over && 'opacity-0')} />
      <div className="relative mx-auto flex min-h-16 max-w-page items-center gap-6 px-gutter">{children}</div>
    </header>
  );
}
