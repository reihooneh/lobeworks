// The "pocket beam" challenge: anyone can submit a three-element 2 m Yagi and
// the server re-scores it with the moment-method solver, so a number on the
// board is always one the physics produced, never one the client claimed.
//
// Storage is a small JSON file (DATA_DIR). Render's free instances have an
// ephemeral disk, so the board survives restarts of the process but resets on
// a redeploy or when the instance is recycled; it is re-seeded with the
// textbook design then. That trade-off is documented in HOW-IT-WORKS.md.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ValidationError } from '../src/core/validate.js';
import { scoreDesign, textbookYagi, type YagiSpec } from '../src/em/yagi.js';

export const CHALLENGE = {
  id: 'pocket-beam-2m',
  title: 'Pocket beam: three elements on 2 m',
  rules: 'Three elements at 144.3 MHz, 4 mm radius, boom at most 0.90 m, worst SWR on 50 Ω at most 2.0 across ±1.5 %. Highest forward gain wins.',
  freqMHz: 144.3,
  elements: 3,
  boomMax: 0.9,
  radiusMm: 4,
  maxSwr: 2,
};

export const CHALLENGE_SPEC: YagiSpec = {
  freqMHz: CHALLENGE.freqMHz,
  elements: 3,
  boomMax: CHALLENGE.boomMax,
  radiusMm: CHALLENGE.radiusMm,
  z0: 50,
  wGain: 1,
  wFb: 0,
  wSwr: 0,
  seed: 1,
  budgetMs: 0,
  generations: 0,
};

export interface Submission {
  name: string;
  lengths: number[];
  positions: number[];
}

export interface Entry {
  name: string;
  gainDbi: number;
  fb: number;
  swr: number;
  lengths: number[];
  positions: number[];
  at: string;
}

export interface Scored {
  gainDbi: number;
  fb: number;
  swr: number;
}

export function scoreSubmission(s: Submission): Scored {
  const r = scoreDesign(CHALLENGE_SPEC, s.lengths, s.positions);
  return { gainDbi: r.gainDbi, fb: Math.min(r.fb, 60), swr: Number.isFinite(r.swr) ? r.swr : 999 };
}

const round = (v: number, d = 4) => Number(v.toFixed(d));

export class Leaderboard {
  private entries: Entry[] = [];
  private readonly file: string | null;
  private recent = new Map<string, number>();

  constructor(dataDir: string | null, private readonly size = 20) {
    this.file = dataDir ? join(dataDir, 'leaderboard.json') : null;
    if (this.file) {
      try {
        mkdirSync(dataDir!, { recursive: true });
        const raw = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
        if (Array.isArray(raw)) this.entries = raw.filter(isEntry).slice(0, size);
      } catch {
        /* first start or unreadable: fall through to the seed */
      }
    }
    if (this.entries.length === 0) {
      const t = textbookYagi(CHALLENGE_SPEC);
      const s = { name: 'Textbook start', lengths: t.lengths.map((v) => round(v)), positions: t.positions.map((v) => round(v)) };
      const sc = scoreSubmission(s);
      this.entries.push({ ...s, gainDbi: round(sc.gainDbi, 3), fb: round(sc.fb, 2), swr: round(sc.swr, 3), at: new Date(0).toISOString() });
    }
  }

  top(): Entry[] {
    return this.entries.slice();
  }

  /** Validate an untrusted submission (throws ValidationError). */
  parse(body: unknown): Submission {
    const p: string[] = [];
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ValidationError(['body must be an object']);
    const b = body as Record<string, unknown>;
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!/^[A-Za-z0-9 _.-]{2,24}$/.test(name)) p.push('name: 2–24 letters, digits, spaces, dot, dash or underscore');
    const arr = (k: string, lo: number, hi: number): number[] => {
      const v = b[k];
      if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi)) {
        p.push(`${k}: three numbers between ${lo} and ${hi} m`);
        return [];
      }
      return v as number[];
    };
    const lengths = arr('lengths', 0.6, 1.3);
    const positions = arr('positions', 0, CHALLENGE.boomMax);
    if (positions.length === 3) {
      if (positions[0] !== 0) p.push('positions: the reflector sits at 0');
      if (!(positions[1]! - positions[0]! >= 0.1 && positions[2]! - positions[1]! >= 0.1)) p.push('positions: elements at least 0.1 m apart, in order');
    }
    for (const k of Object.keys(b)) if (!['name', 'lengths', 'positions'].includes(k)) p.push(`unknown field "${k.slice(0, 20)}"`);
    if (p.length) throw new ValidationError(p);
    return { name, lengths: lengths.map((v) => round(v)), positions: positions.map((v) => round(v)) };
  }

  add(s: Submission, sc: Scored, client: string): { accepted: boolean; reason?: string; rank?: number; entry?: Entry } {
    const now = Date.now();
    const who = createHash('sha256').update(client).digest('hex');
    const last = this.recent.get(who) ?? 0;
    if (now - last < 10_000) return { accepted: false, reason: 'one submission every 10 seconds' };
    this.recent.set(who, now);
    if (this.recent.size > 5000) this.recent.clear();
    if (!(sc.swr <= CHALLENGE.maxSwr)) return { accepted: false, reason: `worst SWR ${sc.swr.toFixed(2)} is over ${CHALLENGE.maxSwr}` };
    const same = this.entries.find((e) => e.lengths.join() === s.lengths.join() && e.positions.join() === s.positions.join());
    if (same) return { accepted: false, reason: `that exact design is already on the board as "${same.name}"` };
    const entry: Entry = { ...s, gainDbi: round(sc.gainDbi, 3), fb: round(sc.fb, 2), swr: round(sc.swr, 3), at: new Date(now).toISOString() };
    const all = [...this.entries, entry].sort((a, b) => b.gainDbi - a.gainDbi || a.at.localeCompare(b.at));
    const rank = all.indexOf(entry) + 1;
    if (rank > this.size) return { accepted: false, reason: 'not in the top 20 yet', rank };
    this.entries = all.slice(0, this.size);
    this.save();
    return { accepted: true, rank, entry };
  }

  private save() {
    if (!this.file) return;
    try {
      const tmp = this.file + '.tmp';
      writeFileSync(tmp, JSON.stringify(this.entries));
      renameSync(tmp, this.file);
    } catch {
      /* disk trouble only loses persistence, never a request */
    }
  }
}

function isEntry(e: unknown): e is Entry {
  if (typeof e !== 'object' || e === null) return false;
  const x = e as Record<string, unknown>;
  return typeof x.name === 'string' && typeof x.gainDbi === 'number' && Array.isArray(x.lengths) && Array.isArray(x.positions);
}
