// @ts-nocheck
/**
 * The live background behind Home's top card, chosen in Customize → Top card (lib/hero-wallpapers.ts). Each is mounted
 * only while it is the choice, so the others cost nothing. They sit directly in the card, because Grid Pulse looks up the
 * lines of text to hold back from inside its parent.
 */
import { DEFAULT_WALL_A, DEFAULT_WALL_B } from '../../lib/hero-style';
import { isShaderField } from '../../lib/hero-shaders';
import { isGradientWallpaper, type WallpaperId } from '../../lib/hero-wallpapers';
import { GlyphTide } from '../ui/background-ascii-plasma';
import DataRain from '../ui/data-rain';
import { GridPulse } from '../ui/grid-pulse';
import { HalftoneHorizon } from '../ui/halftone-horizon';
import { ShaderField } from '../ui/shader-field';
import TopologyField from '../ui/topology-field';
import { GradientWall } from './GradientWall';

export function HeroBackdrop({ id, wallA = DEFAULT_WALL_A, wallB = DEFAULT_WALL_B }: { id: WallpaperId; wallA?: string; wallB?: string }) {
  if (isGradientWallpaper(id)) return <GradientWall id={id} a={wallA} b={wallB} />;
  // Keyed, so switching between two shaders starts a fresh canvas.
  if (isShaderField(id)) return <ShaderField key={id} id={id} className="home-hero__wall" />;
  if (id === 'halftone') return <HalftoneHorizon className="home-hero__wall" />;
  if (id === 'grid') return <GridPulse className="home-hero__wall" />;
  if (id === 'rain') return <DataRain className="home-hero__wall" fullscreen={false} />;
  if (id === 'topology') return <TopologyField className="home-hero__wall" />;
  if (id === 'ascii') return <GlyphTide className="home-hero__wall" />;
  return null;
}
