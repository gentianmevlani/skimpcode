// @ts-nocheck
// ISLX: stand-in. Desktop view options (widget text size) are only offered on Morf's desktop, never in the window Home.
export const WIDGET_TEXT = { min: 80, max: 140, step: 10 } as const;
export const DEFAULT_DESKTOP_VIEW = { widgetText: 100 } as const;
export const useDesktopView = () => DEFAULT_DESKTOP_VIEW;
export const setDesktopView = (_patch: unknown): void => undefined;
