// Promise wrapper around the calculation worker. A newer request for the same
// slot supersedes an older one, so fast typing never shows stale results.
import type { ToolResult, Pattern3D } from '../tools/types.js';

export interface HeroResult {
  pattern: Pattern3D;
  peakDbi: number;
  fb: number;
  zin: { re: number; im: number };
  swr: number;
}

type Reply = { seq: number; ok: boolean; result?: ToolResult; hero?: HeroResult; error?: string; problems?: string[]; ms: number };

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, (r: Reply) => void>();

function get(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.js', document.baseURI));
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const cb = pending.get(e.data.seq);
      pending.delete(e.data.seq);
      cb?.(e.data);
    };
  }
  return worker;
}

/** Kill a busy worker (e.g. the user navigated away from a long optimisation). */
export function reset() {
  worker?.terminate();
  worker = null;
  for (const [, cb] of pending) cb({ seq: -1, ok: false, error: 'cancelled', ms: 0 });
  pending.clear();
}

export function runTool(id: string, values: Record<string, unknown>): Promise<Reply> {
  const n = ++seq;
  return new Promise((resolve) => {
    pending.set(n, resolve);
    get().postMessage({ seq: n, kind: 'run', id, values });
  });
}

export function runHero(elements: number): Promise<Reply> {
  const n = ++seq;
  return new Promise((resolve) => {
    pending.set(n, resolve);
    get().postMessage({ seq: n, kind: 'hero', elements });
  });
}
