import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../server/app.js';
import { InlineJobs } from '../../server/jobs.js';
import { Leaderboard } from '../../server/leaderboard.js';
import { RateLimiter } from '../../server/ratelimit.js';

let server: Server;
let base = '';
const logs: Record<string, unknown>[] = [];

beforeAll(async () => {
  const app = createApp({ allowedOrigins: ['https://reihooneh.github.io'], jobs: new InlineJobs(), leaderboard: new Leaderboard(null), log: (e) => logs.push(e) });
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': headers.ip ?? '10.0.0.1', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('API', () => {
  it('healthz answers with security headers', async () => {
    const r = await fetch(base + '/healthz');
    expect(r.status).toBe(200);
    expect((await r.json()).status).toBe('ok');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
  });
  it('CORS allows only the Pages origin', async () => {
    const ok = await fetch(base + '/v1/tools', { headers: { Origin: 'https://reihooneh.github.io' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://reihooneh.github.io');
    const bad = await fetch(base + '/v1/tools', { headers: { Origin: 'https://evil.example' } });
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });
  it('serves a valid-looking OpenAPI document listing every tool', async () => {
    const doc = await (await fetch(base + '/v1/openapi.json')).json();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.paths['/v1/tools/{id}/run'].post.parameters[0].schema.enum.length).toBe(16);
  });
  it('runs a tool headless', async () => {
    const r = await post('/v1/tools/link/run', { freq: 145, dist: 20 }, { ip: '10.0.0.2' });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.result.outputs.snrDb).toBeTypeOf('number');
  });
  it('rejects bad inputs, unknown fields, wrong content type, huge bodies and unknown tools', async () => {
    expect((await post('/v1/tools/link/run', { freq: 1e9 }, { ip: '10.0.0.3' })).status).toBe(400);
    expect((await post('/v1/tools/link/run', { nope: 1 }, { ip: '10.0.0.3' })).status).toBe(400);
    expect((await post('/v1/tools/link/run', '[1,2]', { ip: '10.0.0.3' })).status).toBe(400);
    expect((await post('/v1/tools/link/run', '{bad json', { ip: '10.0.0.3' })).status).toBe(400);
    expect((await fetch(base + '/v1/tools/link/run', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-Forwarded-For': '10.0.0.4' }, body: '{}' })).status).toBe(415);
    expect((await post('/v1/tools/link/run', { pad: 'x'.repeat(20000) }, { ip: '10.0.0.4' })).status).toBe(413);
    expect((await post('/v1/tools/zzz/run', {}, { ip: '10.0.0.4' })).status).toBe(404);
    expect((await post('/v1/tools/../../etc/run', {}, { ip: '10.0.0.4' })).status).toBe(404);
  });
  it('prototype pollution keys are just unknown inputs', async () => {
    const r = await post('/v1/tools/link/run', '{"__proto__":{"x":1},"freq":145}', { ip: '10.0.0.5' });
    expect(r.status).toBe(400);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
  it('optimises a Yagi with a short budget', async () => {
    const r = await post('/v1/yagi/optimise', { freq: 144.3, elements: 3, boomMax: 0.9, radius: 4, z0: 50, goal: 'balanced', budget: 1, seed: 2 }, { ip: '10.0.0.6' });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.result.outputs.gainDbi).toBeGreaterThan(5);
  }, 30_000);
  it('rejects a budget beyond 25 s', async () => {
    expect((await post('/v1/yagi/optimise', { budget: 60 }, { ip: '10.0.0.7' })).status).toBe(400);
  });
  it('leaderboard re-scores submissions and validates names', async () => {
    const board = await (await fetch(base + '/v1/leaderboard')).json();
    expect(board.entries.length).toBe(1);
    const bad = await post('/v1/leaderboard', { name: '<img src=x>', lengths: [1, 1, 1], positions: [0, 0.3, 0.6] }, { ip: '10.0.0.8' });
    expect(bad.status).toBe(400);
    const lie = await post('/v1/leaderboard', { name: 'Fake 99 dBi', lengths: [1.04, 0.98, 0.94], positions: [0, 0.3, 0.75], gainDbi: 99 }, { ip: '10.0.0.8' });
    expect(lie.status).toBe(400);
    const r = await post('/v1/leaderboard', { name: 'Test beam', lengths: [1.03, 0.975, 0.92], positions: [0, 0.32, 0.78] }, { ip: '10.0.0.9' });
    const j = await r.json();
    expect([200, 201]).toContain(r.status);
    if (j.accepted) expect(j.entry.gainDbi).toBeGreaterThan(4);
    else expect(j.reason).toBeTypeOf('string');
  }, 30_000);
  it('rate limits a noisy client', async () => {
    let limited = false;
    for (let i = 0; i < 70; i++) {
      const r = await fetch(base + '/v1/tools', { headers: { 'X-Forwarded-For': '10.9.9.9' } });
      if (r.status === 429) limited = true;
    }
    expect(limited).toBe(true);
  });
  it('logs structured JSON lines without raw IPs', () => {
    expect(logs.length).toBeGreaterThan(5);
    expect(JSON.stringify(logs)).not.toContain('10.0.0.');
  });
  it('token bucket refills over time', () => {
    const rl = new RateLimiter(2, 1000);
    expect(rl.take('a', 0)).toBe(true);
    expect(rl.take('a', 0)).toBe(true);
    expect(rl.take('a', 0)).toBe(false);
    expect(rl.take('a', 600)).toBe(true);
  });
});
