// Job runners. Production starts a fresh worker thread per job, so a slow job
// can be terminated on timeout without leaving the event loop blocked and
// /healthz keeps answering while the optimiser runs.
import { Worker } from 'node:worker_threads';
import type { JobRunner } from './app.js';
import { compute } from './compute.js';

export class WorkerJobs implements JobRunner {
  private running = 0;
  constructor(private readonly script: URL) {}
  busy() {
    return this.running;
  }
  run(kind: 'tool' | 'optimise', payload: unknown, timeoutMs: number): Promise<unknown> {
    this.running++;
    return new Promise((resolve, reject) => {
      const w = new Worker(this.script, { workerData: { kind, payload }, resourceLimits: { maxOldGenerationSizeMb: 256 } });
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        this.running--;
        clearTimeout(timer);
        void w.terminate();
        fn();
      };
      const timer = setTimeout(() => finish(() => reject(new Error('timed out'))), timeoutMs);
      w.on('message', (m: { ok: boolean; value?: unknown; error?: string }) =>
        finish(() => (m.ok ? resolve(m.value) : reject(new Error(m.error ?? 'failed')))),
      );
      w.on('error', (e) => finish(() => reject(e)));
      w.on('exit', (code) => finish(() => reject(new Error(`worker exited with code ${code}`))));
    });
  }
}

/** Runs jobs on the calling thread (tests and local development). */
export class InlineJobs implements JobRunner {
  private running = 0;
  busy() {
    return this.running;
  }
  async run(kind: 'tool' | 'optimise', payload: unknown, timeoutMs: number): Promise<unknown> {
    this.running++;
    try {
      const t0 = Date.now();
      const v = compute(kind, payload);
      if (Date.now() - t0 > timeoutMs) throw new Error('timed out');
      return v;
    } finally {
      this.running--;
    }
  }
}
