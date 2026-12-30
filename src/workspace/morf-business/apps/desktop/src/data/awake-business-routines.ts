import type { RoutineCheckResult } from '../../shared/business-routines';

/** Coalesce awake-local changes; no timer, implicit opt-in, or replay of failed work. */
export function createAwakeRoutineRunner(options: {
  check(): Promise<RoutineCheckResult>;
  changed(): void;
  failed(error: unknown): void;
  paused?(): boolean;
}) {
  let pending = false, disposed = false;
  let running: Promise<void> | null = null;
  async function drain() {
    while (pending && !disposed && !options.paused?.()) {
      pending = false;
      try {
        const result = await options.check();
        if (disposed) return;
        if (result.changed) options.changed();
        // A completed full batch may leave new eligible work. A failed batch needs owner review.
        if (result.status === 'pending' || result.status === 'completed' && result.prepared > 0) pending = true;
      } catch (error) {
        pending = false;
        if (!disposed) options.failed(error);
      }
      if (pending && !disposed) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  function wake(): Promise<void> {
    if (disposed) return Promise.resolve();
    pending = true;
    if (!running) running = drain().finally(() => { running = null; if (pending && !disposed && !options.paused?.()) return wake(); });
    return running;
  }
  return { wake, dispose: () => { disposed = true; pending = false; } };
}
