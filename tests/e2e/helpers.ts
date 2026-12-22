import { expect, type Page } from '@playwright/test';

export const API = 'https://lobeworks-api.onrender.com';

/** Mock the API, record console errors and any request to a foreign host. */
export async function guard(page: Page) {
  const errors: string[] = [];
  const foreign: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    const u = new URL(r.url());
    const own = (u.hostname === 'localhost' && u.port === '4173') || u.origin === API || u.protocol === 'data:' || u.protocol === 'blob:';
    if (!own) foreign.push(r.url());
  });
  await page.route(`${API}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = path === '/healthz' ? { status: 'ok', version: 'test' } : path === '/v1/leaderboard' ? { challenge: { rules: 'Three elements.' }, entries: [{ name: 'Textbook start', gainDbi: 7.2, fb: 12, swr: 1.9 }] } : { error: 'not mocked' };
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': 'http://localhost:4173' }, body: JSON.stringify(body) });
  });
  return { errors, foreign };
}

/** Fail on overlapping text/controls, sideways scroll and SVG text outside its chart. */
export async function checkLayout(page: Page) {
  const report = await page.evaluate(() => {
    const problems: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) problems.push(`sideways scroll: ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const cs = getComputedStyle(el);
      const closed = el.closest('details:not([open])');
      if (closed && !el.closest('summary')) return false; // content of a closed <details> is not rendered
      return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
    };
    const inScroller = (el: Element) => !!el.closest('.table-scroll, .search-results, canvas, svg, .code');
    // Text-bearing leaves and controls.
    const sel = 'h1,h2,h3,p,label,legend,button,a,li,th,td,input,select,summary,strong,small,figcaption,output,.m-value,.m-label,.m-hint,.band,.technique,.badge,.count,.sticker,.api-pill';
    const els = [...document.querySelectorAll(sel)].filter((e) => visible(e) && !inScroller(e));
    const boxes = els.map((e) => ({ e, r: e.getBoundingClientRect() }));
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : ''}("${(e.textContent ?? '').trim().slice(0, 30)}")`;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
        if (a.e.classList.contains('sticker') || b.e.classList.contains('sticker')) continue; // decorative, deliberately overlaps a frame
        const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ix > 2 && iy > 2) problems.push(`overlap: ${name(a.e)} × ${name(b.e)}`);
        if (problems.length > 12) return problems;
      }
    }
    for (const svg of document.querySelectorAll('.chart-body svg')) {
      const sr = svg.getBoundingClientRect();
      const texts = [...svg.querySelectorAll('text')].map((t) => ({ t, r: t.getBoundingClientRect() }));
      for (const { t, r } of texts) {
        if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.top < sr.top - 1 || r.bottom > sr.bottom + 1) problems.push(`svg text outside chart: "${t.textContent}"`);
      }
      for (let i = 0; i < texts.length; i++)
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i]!.r;
          const b = texts[j]!.r;
          const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ix > 1 && iy > 1) problems.push(`svg text overlap: "${texts[i]!.t.textContent}" × "${texts[j]!.t.textContent}"`);
        }
    }
    return problems;
  });
  expect(report, report.join('\n')).toEqual([]);
}

export async function checkCsp(page: Page) {
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toBeTruthy();
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe-inline');
  expect(csp).not.toContain('unsafe-eval');
  expect(csp).toMatch(/connect-src 'self' https:\/\/lobeworks-api\.onrender\.com(;|$)/);
  expect(await page.locator('script:not([src])').count()).toBe(0);
  // three.js and OrbitControls size the canvas through the CSSOM, which the CSP allows; markup has no style attributes.
  expect(await page.locator('[style]:not(canvas)').count()).toBe(0);
}
