// The CPU-heavy work, kept free of HTTP concerns so it can run in a worker
// thread in production and inline in tests.
import { TOOL_BY_ID } from '../src/tools/registry.js';
import { yagiTool } from '../src/tools/yagi.js';
import type { Inputs } from '../src/tools/types.js';
import { scoreSubmission, type Submission } from './leaderboard.js';

export type Job = { kind: 'tool'; payload: { id: string; values: unknown } } | { kind: 'optimise'; payload: unknown };

export function compute(kind: 'tool' | 'optimise', payload: unknown): unknown {
  if (kind === 'optimise') return yagiTool.run(payload as Inputs);
  const { id, values } = payload as { id: string; values: unknown };
  if (id === '__leaderboard') return scoreSubmission(values as Submission);
  const tool = TOOL_BY_ID.get(id);
  if (!tool) throw new Error('no such tool');
  return tool.run(values as Inputs);
}
