import { parentPort, workerData } from 'node:worker_threads';
import { runVibeJob, type VibeJob } from './vibecheck-jobs';

// One job, then exit. Only the main process starts this, with a folder it has checked.
void runVibeJob(workerData as VibeJob).then(
  (result) => parentPort?.postMessage({ result }),
  (error: unknown) => parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) }),
);
