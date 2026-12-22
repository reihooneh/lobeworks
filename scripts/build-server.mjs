// Bundle the API (server + worker thread) into server-dist/ for Render.
import { build } from 'esbuild';

await build({
  entryPoints: { server: 'server/server.ts', worker: 'server/worker.ts' },
  outdir: 'server-dist',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
});
