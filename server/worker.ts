// Worker-thread entry: runs one job and posts the result back.
import { parentPort, workerData } from 'node:worker_threads';
import { compute } from './compute.js';

const { kind, payload } = workerData as { kind: 'tool' | 'optimise'; payload: unknown };
try {
  parentPort!.postMessage({ ok: true, value: compute(kind, payload) });
} catch (e) {
  parentPort!.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
}
