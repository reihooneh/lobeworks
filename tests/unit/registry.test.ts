import { describe, it, expect } from 'vitest';
import { TOOLS, TOOL_BY_ID, WORKFLOWS } from '../../src/tools/registry.js';
import { CATEGORIES } from '../../src/tools/types.js';
import { validateInputs } from '../../src/core/validate.js';

describe('registry', () => {
  it('has 16 tools with unique ids in known categories', () => {
    expect(TOOLS.length).toBe(16);
    expect(new Set(TOOLS.map((t) => t.id)).size).toBe(16);
    for (const t of TOOLS) expect(CATEGORIES.some((c) => c.id === t.category)).toBe(true);
  });
  it('every tool documents its method, limits and references and has presets', () => {
    for (const t of TOOLS) {
      expect(t.method.length, t.id).toBeGreaterThan(0);
      expect(t.limits.length, t.id).toBeGreaterThan(0);
      expect(t.references.length, t.id).toBeGreaterThanOrEqual(2);
      expect(t.presets.length, t.id).toBeGreaterThanOrEqual(3);
      expect(t.keywords.length, t.id).toBeGreaterThan(0);
    }
  });
  it('every chain points to a real tool and yields valid inputs', () => {
    for (const t of TOOLS) {
      if (!t.chains?.length) continue;
      const { values } = validateInputs(t.fields, t.presets[0]!.values, 'lenient');
      const out = t.run(values).outputs;
      for (const ch of t.chains) {
        const target = TOOL_BY_ID.get(ch.to);
        expect(target, `${t.id} → ${ch.to}`).toBeDefined();
        const mapped = ch.map(out);
        const { problems } = validateInputs(target!.fields, mapped, 'lenient');
        expect(problems, `${t.id} → ${ch.to}`).toEqual([]);
      }
    }
  }, 60_000);
  it('workflow steps are tools and each step chains to the next', () => {
    for (const w of WORKFLOWS) {
      for (let i = 0; i + 1 < w.steps.length; i++) {
        const t = TOOL_BY_ID.get(w.steps[i]!)!;
        expect(t, w.id).toBeDefined();
        expect(t.chains?.some((c) => c.to === w.steps[i + 1]), `${w.id}: ${w.steps[i]} → ${w.steps[i + 1]}`).toBe(true);
      }
    }
  });
  it('lenient validation of hostile URL values falls back to defaults', () => {
    const t = TOOL_BY_ID.get('wire')!;
    const { values, problems } = validateInputs(t.fields, { freq: '1e309', wires: [[1, 2]], ground: '<script>', evil: 1 }, 'lenient');
    expect(problems.length).toBe(4);
    expect(values.freq).toBe(145);
    expect(values.ground).toBe('free');
  });
});
