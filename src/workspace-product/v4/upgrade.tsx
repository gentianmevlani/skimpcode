/** Nothing is locked in the open-source build. */
type Toast = (message: string, tone?: 'ok' | 'error') => void;
export const startUpgrade = (_toast: Toast, _onSeat?: () => void): void => undefined;
export const useSeatLocked = (): boolean => false;
export const UpgradeButton = (_props: { readonly toast: Toast; readonly onSeat?: () => void; readonly children?: string; readonly role?: string; readonly title?: string }) => null;
