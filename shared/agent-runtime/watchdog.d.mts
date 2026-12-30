/** Pids below `rootPid` that are a bare `cat` starved of input, from `ps -axo pid=,ppid=,etime=,args=` output. */
export function findStarvedReaders(psOutput: string, rootPid: number, minSeconds?: number): number[];
/** Watches an agent CLI that has gone quiet while it runs a command. `noticeMs: Infinity` leaves out the "still running" notices. */
export function startWatchdog(options: {
  readonly pid: number;
  readonly onNotice?: (text: string) => void;
  readonly tickMs?: number;
  readonly noticeMs?: number;
  readonly starvedSeconds?: number;
}): {
  heard(): void;
  tool(step: { readonly id: string; readonly name?: string; readonly target?: string; readonly done?: boolean }): void;
  stop(): void;
};
