/**
 * Morf reaches Composio through its own site when the owner has saved no key. SkimpCode has no such site: QuickBooks,
 * Shopify and Square use only the owner's own Composio key, so this proxy is never made (`proxy: null`).
 */
export interface ComposioProxy {
  execute(...args: unknown[]): Promise<never>;
  active(...args: unknown[]): Promise<never>;
  accountStatus(...args: unknown[]): Promise<never>;
  link(...args: unknown[]): Promise<never>;
}
export const proxyState = (_e: unknown): 'signed-out' | 'needs-app' | null => null;
export const proxyWhy = (_e: unknown, _name: string): string | null => null;
