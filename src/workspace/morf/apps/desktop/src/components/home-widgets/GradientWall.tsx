// @ts-nocheck
/**
 * The colour-wash wallpapers of the top card (lib/hero-wallpapers.ts GRADIENT_WALLPAPERS): three soft colour pools that
 * drift slowly, in CSS alone. Your colours takes the owner's two. Still under reduced motion.
 */
import type { CSSProperties } from 'react';

import type { WallpaperId } from '../../lib/hero-wallpapers';

import './gradient-wall.css';

export function GradientWall({ id, a, b }: { id: WallpaperId; a: string; b: string }) {
  const style = id === 'custom' ? ({ '--gw-a': a, '--gw-b': b } as CSSProperties) : undefined;
  return <div className={`home-hero__wall gradient-wall gradient-wall--${id}`} style={style} aria-hidden="true" />;
}

/**
 * The plain desktop of a business whose website Morf read (lib/business-brand.ts brandWall): the same drifting pools, on
 * the site's own paper and in its own colours.
 */
export function BrandWall({ base, a, b }: { base: string; a: string; b: string }) {
  return <div className="home-hero__wall gradient-wall gradient-wall--brand" style={{ '--gw-base': base, '--gw-a': a, '--gw-b': b } as CSSProperties} aria-hidden="true" />;
}
