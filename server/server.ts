// Entry point on Render: `node server-dist/server.js`.
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { WorkerJobs } from './jobs.js';
import { Leaderboard } from './leaderboard.js';

const port = Number(process.env.PORT ?? 10000);
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? 'https://reihooneh.github.io').split(',').map((s) => s.trim()).filter(Boolean);
const dataDir = process.env.DATA_DIR ?? '/tmp/lobeworks';

const app = createApp({
  allowedOrigins,
  jobs: new WorkerJobs(new URL('./worker.js', import.meta.url)),
  leaderboard: new Leaderboard(dataDir),
});
const server = createServer(app);
server.headersTimeout = 20_000;
server.requestTimeout = 60_000;
server.keepAliveTimeout = 5_000;
server.maxRequestsPerSocket = 100;
server.listen(port, () => process.stdout.write(JSON.stringify({ level: 'info', msg: 'listening', port, allowedOrigins }) + '\n'));
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => server.close(() => process.exit(0)));
