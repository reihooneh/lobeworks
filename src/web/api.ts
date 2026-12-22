// Client for the Render API. The free instance sleeps after ~15 idle minutes
// and takes up to a minute to wake, so every call reports a "waking" state and
// nothing on the site depends on the API: it only adds longer searches and the
// shared leaderboard.
export const API_BASE = 'https://lobeworks-api.onrender.com';

export type ApiState = 'unknown' | 'waking' | 'ready' | 'offline';
let state: ApiState = 'unknown';
const listeners = new Set<(s: ApiState) => void>();

export const apiState = () => state;
export function onApiState(fn: (s: ApiState) => void) {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}
function set(s: ApiState) {
  state = s;
  for (const fn of listeners) fn(s);
}

async function fetchJson(path: string, init: RequestInit = {}, timeoutMs = 75_000): Promise<{ status: number; body: unknown }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(API_BASE + path, { ...init, signal: ctl.signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
    const text = await r.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: 'unexpected reply' };
    }
    return { status: r.status, body };
  } finally {
    clearTimeout(t);
  }
}

let wakePromise: Promise<boolean> | null = null;

/** Ping /healthz, showing "waking" if it takes more than a moment. */
export function wake(): Promise<boolean> {
  if (state === 'ready') return Promise.resolve(true);
  if (wakePromise) return wakePromise;
  const slow = setTimeout(() => set('waking'), 1200);
  wakePromise = fetchJson('/healthz', {}, 75_000)
    .then((r) => {
      const ok = r.status === 200 && (r.body as { status?: string })?.status === 'ok';
      set(ok ? 'ready' : 'offline');
      return ok;
    })
    .catch(() => {
      set('offline');
      return false;
    })
    .finally(() => {
      clearTimeout(slow);
      wakePromise = null;
    });
  return wakePromise;
}

export async function post(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  const up = await wake();
  if (!up) throw new Error('The server is not answering right now. Everything else on this page still works in your browser.');
  return fetchJson(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

export async function get(path: string): Promise<{ status: number; body: unknown }> {
  const up = await wake();
  if (!up) throw new Error('The server is not answering right now.');
  return fetchJson(path);
}
