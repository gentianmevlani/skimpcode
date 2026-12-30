/** The frame of Home › Tools: its page and the theme's own colors. The dashboard and the deploy panel use it too. */
import type { CSSProperties, ReactNode } from 'react';
import { useLook } from './look';
import './pages.css';
import './tools.css';

export function Tinted({ children, ...rest }: { readonly children: ReactNode; readonly 'data-testid'?: string }) {
  const { color, ground, ink } = useLook();
  return <div className="hp tl" style={{ '--tint': color, '--ground': ground, '--ink': ink } as CSSProperties} {...rest}>{children}</div>;
}
