// Build the static site into dist/: bundle the app and the worker (three.js
// included, so nothing loads from a CDN), copy the HTML, CSS and fonts.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/fonts', { recursive: true });
await build({
  entryPoints: { app: 'src/web/main.ts', worker: 'src/web/worker.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
});
cpSync('site', 'dist', { recursive: true });
copyFileSync('src/web/styles.css', 'dist/styles.css');
const fonts = {
  unbounded: [600, 800],
  'work-sans': [400, 500, 700],
  'martian-mono': [400, 600],
};
for (const [fam, weights] of Object.entries(fonts)) {
  for (const w of weights) copyFileSync(`node_modules/@fontsource/${fam}/files/${fam}-latin-${w}-normal.woff2`, `dist/fonts/${fam}-${w}.woff2`);
}
// A no-JS-needed 404 that sends people back to the hub.
writeFileSync('dist/404.html', readFileSync('dist/index.html', 'utf8'));
writeFileSync('dist/.nojekyll', '');
console.log('site built in dist/');
