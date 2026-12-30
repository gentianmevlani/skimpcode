/**
 * Open terminals, kept apart from xterm-pane.tsx so the composer can read them (@terminal)
 * without loading xterm itself.
 */
interface LiveTerminal {
  primary: boolean;
  readonly term: { readonly buffer: { readonly active: { readonly length: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined } } };
}

export type PtyBridge = {
  ptyOpen(cwd: string, cols: number, rows: number): Promise<{ id: string; shell: string }>;
  ptyWrite(id: string, data: string): Promise<boolean>;
  ptyResize(id: string, cols: number, rows: number): Promise<boolean>;
  ptyClose(id: string): Promise<boolean>;
  onPtyData(l: (p: { id: string; data: string }) => void): () => void;
  onPtyExit(l: (p: { id: string; code: number | null }) => void): () => void;
};

export const ptyBridge = (): PtyBridge | null => {
  const b = (window as unknown as { islx?: Partial<PtyBridge> }).islx;
  return b?.ptyOpen && b.ptyWrite && b.ptyResize && b.ptyClose && b.onPtyData && b.onPtyExit ? b as PtyBridge : null;
};

export const live = new Map<string, LiveTerminal>();

/** The last `lines` lines of the primary terminal (else any open one), for the composer's @terminal. */
export function terminalSnapshot(lines = 200): string | null {
  const entry = [...live.values()].find(e => e.primary) ?? [...live.values()][0];
  if (!entry) return null;
  const buf = entry.term.buffer.active;
  const out: string[] = [];
  for (let i = Math.max(0, buf.length - lines); i < buf.length; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '');
  return out.join('\n').replace(/\n+$/, '');
}
