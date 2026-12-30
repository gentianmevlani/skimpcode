import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MIN_H, MIN_W, contentSize, needsPreview } from '../src/workspace-product/v4/home/free-layout';
import { WIDGET_CATALOG, WIDGET_KINDS, type WidgetKind } from '../src/workspace-product/v4/home/home-layout';
import { CalculatorWidget, CalendarWidget } from '../src/workspace-product/v4/home/more-widgets';
import { PreviewContext, WidgetPreview } from '../src/workspace-product/v4/home/WidgetPreview';

function compact(kind: WidgetKind, child: ReactNode) {
  const value = { kind, label: WIDGET_CATALOG[kind].label, expand: () => {} };
  return renderToStaticMarkup(createElement(PreviewContext.Provider, { value }, child));
}

describe('Compact Home widgets', () => {
  it('accounts for both grid dimensions and the space available after a window resize', () => {
    expect(needsPreview(MIN_W, MIN_H, 0, 0, 14)).toBe(true);
    expect(needsPreview(3, 4, 104, 59, 14)).toBe(false);
    expect(needsPreview(3, 4, 72, 43, 14)).toBe(true);
    expect(needsPreview(6, 3, 88, 51, 14)).toBe(true);
    expect(needsPreview(6, 4, 88, 51, 14)).toBe(false);
  });

  it('provides an accessible action and readable zero for every widget kind', () => {
    for (const kind of WIDGET_KINDS) {
      const html = compact(kind, createElement(WidgetPreview, { value: 0 }));
      expect(html).toContain('aria-label="Expand ' + renderToStaticMarkup(WIDGET_CATALOG[kind].label) + ' · 0"');
      expect(html).toContain('<strong>0</strong>');
      expect(html).toContain('aria-haspopup="dialog"');
    }
  });

  it('keeps data tables and metrics in roomy two-cell spans without changing the saved layout', () => {
    expect(needsPreview(2, 6, 190, 86, 14)).toBe(false);
    expect(contentSize(2, 6, 190, 86, 14)).toBe('tall');
    expect(needsPreview(6, 2, 190, 86, 14)).toBe(false);
    expect(contentSize(6, 2, 190, 86, 14)).toBe('wide');
    expect(needsPreview(2, 6, 110, 62, 14)).toBe(true);
    expect(needsPreview(6, 2, 110, 62, 14)).toBe(true);
  });

  it('keeps secondary readings accessible when the label or value is clipped', () => {
    const tile = compact('insights', createElement(WidgetPreview, {
      value: 0, detail: 'Tokens saved', readings: [{ label: 'Tokens used', value: 235 }],
    }));
    expect(tile).toContain('aria-label="Expand Usage insights · 0 · Tokens saved · Tokens used 235"');
    expect(tile).toContain('<b>235</b>');
  });

  it('keeps the calculator value and calendar date visible without squeezing their grids', () => {
    const calculator = compact('calculator', createElement(CalculatorWidget));
    expect(calculator).toContain('<strong>0</strong>');
    expect(calculator).not.toContain('All clear');
    const calendar = createElement(CalendarWidget, { size: 'sm' });
    expect(compact('calendar', calendar)).toMatch(/<strong>[^<]+<\/strong>/);
    expect(compact('calendar', calendar)).not.toContain('role="grid"');
    expect(renderToStaticMarkup(calendar)).toContain('role="grid"');
  });
});
