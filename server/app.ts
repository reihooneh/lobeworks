// Lobeworks API: the same TypeScript engine as the website, behind a small,
// defensive HTTP service. No framework: node:http keeps the attack surface and
// the dependency list tiny.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { TOOLS, TOOL_BY_ID } from '../src/tools/registry.js';
import { validateInputs, ValidationError } from '../src/core/validate.js';
import type { Field } from '../src/tools/types.js';
import { yagiTool } from '../src/tools/yagi.js';
import { openapi } from './openapi.js';
import { RateLimiter } from './ratelimit.js';
import { Leaderboard, CHALLENGE } from './leaderboard.js';

export const VERSION = '1.0.0';
export const MAX_BODY = 16 * 1024;

export interface JobRunner {
  /** Run a CPU-heavy job off the request thread; rejects on timeout. */
  run(kind: 'tool' | 'optimise', payload: unknown, timeoutMs: number): Promise<unknown>;
  busy(): number;
}

export interface AppOptions {
  allowedOrigins: string[];
  jobs: JobRunner;
  leaderboard: Leaderboard;
  log?: (entry: Record<string, unknown>) => void;
  maxConcurrentJobs?: number;
}

/** The API's version of the Yagi fields: the same as the browser, but up to 25 s of search. */
export const OPTIMISE_FIELDS: Field[] = yagiTool.fields.map((f) =>
  f.key === 'budget' && f.kind === 'number' ? { ...f, max: 25, help: 'Search time on the server, up to 25 s.' } : f,
);

class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly details?: string[]) {
    super(message);
  }
}

const hashIp = (ip: string) => createHash('sha256').update(ip).digest('hex').slice(0, 12);

function clientIp(req: IncomingMessage): string {
  // Render sits behind a proxy that sets X-Forwarded-For; the first entry is the client.
  const xf = req.headers['x-forwarded-for'];
  const first = (Array.isArray(xf) ? xf[0] : xf)?.split(',')[0]?.trim();
  return (first && first.length < 64 ? first : req.socket.remoteAddress) ?? 'unknown';
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json\b/i.test(type)) throw new HttpError(415, 'send JSON with Content-Type: application/json');
  const declared = Number(req.headers['content-length'] ?? '0');
  if (declared > MAX_BODY) throw new HttpError(413, `body larger than ${MAX_BODY} bytes`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, `body larger than ${MAX_BODY} bytes`);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'body is not valid JSON');
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

export function createApp(opts: AppOptions) {
  const general = new RateLimiter(60, 60_000);
  const heavy = new RateLimiter(6, 60_000);
  const log = opts.log ?? ((e) => process.stdout.write(JSON.stringify(e) + '\n'));
  const maxJobs = opts.maxConcurrentJobs ?? 2;
  const started = Date.now();

  function send(res: ServerResponse, status: number, body: unknown) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
    });
    res.end(text);
  }

  function cors(req: IncomingMessage, res: ServerResponse) {
    const origin = req.headers.origin;
    if (origin && opts.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
  }

  async function heavyJob(kind: 'tool' | 'optimise', payload: unknown, timeoutMs: number) {
    if (opts.jobs.busy() >= maxJobs) throw new HttpError(503, 'the server is busy with other calculations; try again in a moment');
    try {
      return await opts.jobs.run(kind, payload, timeoutMs);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/timed out/.test(msg)) throw new HttpError(504, 'the calculation took too long');
      throw new HttpError(422, msg.slice(0, 300));
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (path !== '/healthz' && !general.take(ip)) throw new HttpError(429, 'too many requests; slow down');

    if (method === 'GET' && (path === '/healthz' || path === '/v1/healthz')) {
      return send(res, 200, { status: 'ok', version: VERSION, uptimeS: Math.round((Date.now() - started) / 1000), jobsRunning: opts.jobs.busy() });
    }
    if (method === 'GET' && path === '/v1/openapi.json') return send(res, 200, openapi(VERSION));
    if (method === 'GET' && path === '/v1/tools') {
      return send(res, 200, {
        tools: TOOLS.map((t) => ({ id: t.id, title: t.title, category: t.category, problem: t.problem, technique: t.technique, fields: t.fields })),
      });
    }
    const runMatch = /^\/v1\/tools\/([a-z0-9]{2,20})\/run$/.exec(path);
    if (runMatch) {
      if (method !== 'POST') throw new HttpError(405, 'use POST');
      const tool = TOOL_BY_ID.get(runMatch[1]!);
      if (!tool) throw new HttpError(404, 'no such tool');
      if (!heavy.take(ip)) throw new HttpError(429, 'too many calculations; wait a minute');
      const body = await readJson(req);
      if (!isPlainObject(body)) throw new HttpError(400, 'body must be a JSON object of inputs');
      const { values } = validateInputs(tool.fields, body, 'strict');
      const result = await heavyJob('tool', { id: tool.id, values }, 20_000);
      return send(res, 200, { tool: tool.id, inputs: values, result });
    }
    if (path === '/v1/yagi/optimise') {
      if (method !== 'POST') throw new HttpError(405, 'use POST');
      if (!heavy.take(ip)) throw new HttpError(429, 'too many calculations; wait a minute');
      const body = await readJson(req);
      if (!isPlainObject(body)) throw new HttpError(400, 'body must be a JSON object of inputs');
      const { values } = validateInputs(OPTIMISE_FIELDS, body, 'strict');
      const budget = values.budget as number;
      const result = await heavyJob('optimise', values, budget * 1000 + 15_000);
      return send(res, 200, { inputs: values, result });
    }
    if (path === '/v1/leaderboard') {
      if (method === 'GET') return send(res, 200, { challenge: CHALLENGE, entries: opts.leaderboard.top() });
      if (method !== 'POST') throw new HttpError(405, 'use GET or POST');
      if (!heavy.take(ip)) throw new HttpError(429, 'too many submissions; wait a minute');
      const body = await readJson(req);
      const entry = opts.leaderboard.parse(body); // throws ValidationError
      const scored = await heavyJob('tool', { id: '__leaderboard', values: entry }, 15_000);
      const placed = opts.leaderboard.add(entry, scored as never, ip);
      return send(res, placed.accepted ? 201 : 200, placed);
    }
    throw new HttpError(404, 'not found');
  }

  return async function handler(req: IncomingMessage, res: ServerResponse) {
    const t0 = Date.now();
    const ip = clientIp(req);
    req.setTimeout(30_000);
    cors(req, res);
    let status = 500;
    try {
      await route(req, res, ip);
      status = res.statusCode;
    } catch (e) {
      if (e instanceof HttpError) {
        status = e.status;
        send(res, e.status, { error: e.message, ...(e.details ? { details: e.details } : {}) });
      } else if (e instanceof ValidationError) {
        status = 400;
        send(res, 400, { error: 'invalid input', details: e.problems.slice(0, 20).map((p) => p.slice(0, 200)) });
      } else {
        status = 500;
        log({ level: 'error', msg: 'unhandled', err: e instanceof Error ? e.message : String(e) });
        if (!res.headersSent) send(res, 500, { error: 'internal error' });
      }
    } finally {
      log({ t: new Date().toISOString(), level: status >= 500 ? 'error' : 'info', method: req.method, path: (req.url ?? '').split('?')[0]!.slice(0, 80), status, ms: Date.now() - t0, client: hashIp(ip) });
    }
  };
}
