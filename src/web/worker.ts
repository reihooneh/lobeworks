// Every calculation runs here, off the main thread, so the page never freezes
// while the moment-method solver or an optimiser is busy.
import { TOOL_BY_ID } from '../tools/registry.js';
import { validateInputs } from '../core/validate.js';
import { analyse } from '../em/analyse.js';
import { textbookYagi, yagiModel, type YagiSpec } from '../em/yagi.js';

export type WorkerRequest =
  | { seq: number; kind: 'run'; id: string; values: Record<string, unknown> }
  | { seq: number; kind: 'hero'; elements: number };

const scope = self as unknown as { onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null; postMessage: (m: unknown) => void };

scope.onmessage = (e) => {
  const msg = e.data;
  const t0 = performance.now();
  try {
    if (msg.kind === 'hero') {
      const n = Math.max(2, Math.min(8, Math.floor(msg.elements)));
      const freq = 144.3;
      if (n === 2) {
        // Reflector + driven element only.
        const spec = heroSpec(3, freq);
        const t = textbookYagi(spec);
        const model = yagiModel(t.lengths.slice(0, 2), t.positions.slice(0, 2), 4);
        scope.postMessage({ seq: msg.seq, ok: true, hero: summarise(analyse(model, freq * 1e6, 50, 31, 61)), ms: performance.now() - t0 });
        return;
      }
      const t = textbookYagi(heroSpec(n, freq));
      const a = analyse(yagiModel(t.lengths, t.positions, 4), freq * 1e6, 50, 31, 61);
      scope.postMessage({ seq: msg.seq, ok: true, hero: summarise(a), ms: performance.now() - t0 });
      return;
    }
    const tool = TOOL_BY_ID.get(msg.id);
    if (!tool) throw new Error('unknown tool');
    const { values } = validateInputs(tool.fields, msg.values, 'strict');
    const result = tool.run(values);
    scope.postMessage({ seq: msg.seq, ok: true, result, ms: performance.now() - t0 });
  } catch (err) {
    const problems = (err as { problems?: string[] }).problems;
    scope.postMessage({ seq: msg.seq, ok: false, error: err instanceof Error ? err.message : String(err), problems });
  }
};

function heroSpec(n: number, freq: number): YagiSpec {
  return { freqMHz: freq, elements: n, boomMax: 40, radiusMm: 4, z0: 50, wGain: 1, wFb: 0, wSwr: 0, seed: 1, budgetMs: 0, generations: 0 };
}

function summarise(a: ReturnType<typeof analyse>) {
  return { pattern: a.pattern, peakDbi: a.peakDbi, fb: a.frontToBack, zin: a.zin, swr: a.swr };
}
