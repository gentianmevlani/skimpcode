/** What SkimpCode's main process sees of My Business (see mount.d.ts for why the typecheck stops here). */
export interface MyBusinessHostDeps {
  handle(channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
  /** The business's folders and the PDFs it makes are kept under here. */
  readonly dataDir: string;
  /** False for a throwaway install or a test run: this Mac's messages, mail and calls are neither read nor sent from. */
  readonly personal: boolean;
  /** The owner's own saved keys, read only when a call is made. The page never sees them. */
  key(service: 'composio' | 'stripe'): string | null;
  /** One question about texts, answered by the owner's own signed-in agent. */
  ask(prompt: string): Promise<string>;
}
export declare function registerMyBusiness(deps: MyBusinessHostDeps): void;
