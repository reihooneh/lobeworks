// Lobeworks single-page app: hub, tool pages, workflows and methods, all
// driven by the tool declarations in src/tools.
import { CATEGORIES, type Field, type Inputs, type ToolDef, type ToolResult, type TableField, type Category } from '../tools/types.js';
import { TOOLS, TOOL_BY_ID, WORKFLOWS } from '../tools/registry.js';
import { validateInputs } from '../core/validate.js';
import { h, clear, $ } from './dom.js';
import { chartCard } from './charts.js';
import { createPatternView, type PatternView } from './pattern3d.js';
import { runTool, runHero, reset as resetWorker } from './runner.js';
import { decodeInputs, encodeInputs } from './share.js';
import { download, toCsv, toJson, svgToPng, slug } from './exporters.js';
import { API_BASE, onApiState, wake, post, get, type ApiState } from './api.js';

const app = $('#app')!;
let disposers: (() => void)[] = [];
const onLeave = (fn: () => void) => disposers.push(fn);

const catOf = (id: string): Category => CATEGORIES.find((c) => c.id === id)!;
const toolsIn = (cat: string) => TOOLS.filter((t) => t.category === cat);
const href = (path: string) => `#${path}`;

// ---------------------------------------------------------------- header ---

function header() {
  const pill = h('span', { class: 'api-pill', role: 'status', 'aria-live': 'polite' }, 'API');
  onApiState((st: ApiState) => {
    pill.className = `api-pill ${st}`;
    pill.textContent = st === 'ready' ? 'API ready' : st === 'waking' ? 'Waking the server…' : st === 'offline' ? 'API asleep' : 'API';
  });
  const input = h('input', { type: 'search', id: 'search', placeholder: 'Search 16 tools  ( / )', 'aria-label': 'Search tools', autocomplete: 'off', spellcheck: 'false' });
  const results = h('ul', { class: 'search-results', id: 'search-results', role: 'listbox', hidden: true });
  const render = () => {
    const q = input.value.trim().toLowerCase();
    clear(results);
    if (!q) {
      results.hidden = true;
      return;
    }
    const scored = TOOLS.map((t) => {
      const hay = [t.title, t.problem, t.technique, ...t.keywords, catOf(t.category).title].join(' ').toLowerCase();
      const words = q.split(/\s+/);
      const score = words.reduce((s, w) => s + (t.title.toLowerCase().includes(w) ? 3 : hay.includes(w) ? 1 : -10), 0);
      return { t, score };
    })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
    if (!scored.length) results.append(h('li', { class: 'empty' }, 'No tool matches. Try "antenna", "filter" or "noise".'));
    for (const { t } of scored) {
      results.append(
        h('li', { role: 'option' }, h('a', { href: href(`/t/${t.id}`), class: `cat-${t.category}`, onclick: () => (input.value = '') }, h('strong', {}, t.title), h('span', {}, t.problem))),
      );
    }
    results.hidden = false;
  };
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const a = results.querySelector('a');
      if (a) {
        location.hash = a.getAttribute('href')!;
        input.value = '';
        render();
        input.blur();
      }
    } else if (e.key === 'Escape') {
      input.value = '';
      render();
    }
  });
  input.addEventListener('blur', () => setTimeout(() => (results.hidden = true), 150));
  input.addEventListener('focus', render);
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
      e.preventDefault();
      input.focus();
    }
  });
  const bar = h(
    'header',
    { class: 'topbar' },
    h('a', { href: '#/', class: 'brand', 'aria-label': 'Lobeworks home' }, logo(), h('span', {}, 'Lobeworks')),
    h('nav', { class: 'nav', 'aria-label': 'Main' }, h('a', { href: '#/tools' }, 'Tools'), h('a', { href: '#/workflows' }, 'Workflows'), h('a', { href: '#/methods' }, 'Methods'), h('a', { href: '#/api' }, 'API')),
    h('div', { class: 'search' }, input, results),
    pill,
  );
  document.body.prepend(bar);
}

function logo(): HTMLElement {
  const box = h('span', { class: 'logo', 'aria-hidden': 'true' });
  box.append(
    (() => {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 32 32');
      svg.setAttribute('width', '28');
      svg.setAttribute('height', '28');
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', 'M4 16 C4 6 13 4 22 10 C30 15 30 17 22 22 C13 28 4 26 4 16 Z');
      p.setAttribute('fill', '#ff4f2e');
      p.setAttribute('stroke', '#111');
      p.setAttribute('stroke-width', '2.5');
      const l = document.createElementNS(ns, 'path');
      l.setAttribute('d', 'M4 6 V26');
      l.setAttribute('stroke', '#111');
      l.setAttribute('stroke-width', '3');
      svg.append(p, l);
      return svg;
    })(),
  );
  return box;
}

// ------------------------------------------------------------------- hub ---

function hub() {
  const stage = h('div', { class: 'hero-stage' });
  const slider = h('input', { type: 'range', min: '2', max: '8', step: '1', value: '5', id: 'hero-elements', 'aria-describedby': 'hero-readout' });
  const readout = h('output', { id: 'hero-readout', for: 'hero-elements', class: 'hero-readout' }, '…');
  const heroCopy = h(
    'div',
    { class: 'hero-copy' },
    h('p', { class: 'kicker' }, 'An open radio-frequency lab'),
    h('h1', {}, 'From a piece of wire to a bit that arrives.'),
    h(
      'p',
      { class: 'lede' },
      'Sixteen working tools on one tested electromagnetics engine. Design an antenna and watch its currents, match it, run the cable, budget the path over a hill, build the receiver, and read off the bit error rate. Every answer shows its method and its working.',
    ),
    h('div', { class: 'hero-actions' }, h('a', { class: 'btn primary', href: '#/t/yagi' }, 'Optimise a Yagi'), h('a', { class: 'btn', href: '#/tools' }, 'Browse all tools')),
  );
  const control = h(
    'div',
    { class: 'hero-control' },
    h('label', { for: 'hero-elements' }, 'Elements on the boom'),
    slider,
    readout,
    h('p', { class: 'hero-note' }, 'Live moment-method solve of a 2 m Yagi in your browser. Drag the pattern to turn it.'),
  );
  const hero = h('section', { class: 'hero' }, heroCopy, h('div', { class: 'hero-visual' }, h('span', { class: 'sticker' }, 'LIVE MoM'), stage, control));
  const stats = h(
    'section',
    { class: 'stats', 'aria-label': 'At a glance' },
    ...[
      ['16', 'tools'],
      ['5', 'categories'],
      ['4', 'workflows'],
      ['1', 'engine, shared by site and API'],
    ].map(([n, l]) => h('div', { class: 'stat' }, h('strong', {}, n!), h('span', {}, l!))),
  );
  app.append(hero, stats, toolGrid(), workflowsSection(), aboutStrip());

  let view: PatternView | null = null;
  const ready = () => {
    view = createPatternView(stage);
    onLeave(() => view?.dispose());
    void drawHero();
  };
  let busy = false;
  let again = false;
  const drawHero = async () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    const n = Number(slider.value);
    const r = await runHero(n);
    busy = false;
    if (r.ok && r.hero) {
      view?.update(r.hero.pattern);
      const label = n === 2 ? 'reflector + driven' : `reflector + driven + ${n - 2} director${n > 3 ? 's' : ''}`;
      readout.textContent = `${n} elements (${label}): ${r.hero.peakDbi.toFixed(1)} dBi, F/B ${Math.min(r.hero.fb, 60).toFixed(0)} dB`;
    }
    if (again) {
      again = false;
      void drawHero();
    }
  };
  slider.addEventListener('input', () => void drawHero());
  requestAnimationFrame(ready);
}

function toolCard(t: ToolDef) {
  return h(
    'a',
    { class: `tool-card cat-${t.category}`, href: href(`/t/${t.id}`) },
    h('span', { class: 'band' }, catOf(t.category).title),
    h('h3', {}, t.title),
    h('p', {}, t.problem),
    h('span', { class: 'technique' }, t.technique),
    t.server ? h('span', { class: 'badge' }, 'also on the API') : null,
  );
}

function toolGrid() {
  const sec = h('section', { class: 'catalogue', id: 'tools', 'aria-label': 'All tools' });
  for (const c of CATEGORIES) {
    sec.append(
      h(
        'div',
        { class: `category cat-${c.id}` },
        h('div', { class: 'category-head' }, h('h2', {}, c.title), h('p', {}, c.blurb), h('span', { class: 'count' }, `${toolsIn(c.id).length} tools`)),
        h('div', { class: 'cards' }, ...toolsIn(c.id).map(toolCard)),
      ),
    );
  }
  return sec;
}

function workflowsSection() {
  return h(
    'section',
    { class: 'workflows', id: 'workflows' },
    h('h2', { class: 'section-title' }, 'Workflows: tools that hand results on'),
    h(
      'div',
      { class: 'flows' },
      ...WORKFLOWS.map((w) =>
        h(
          'article',
          { class: 'flow' },
          h('h3', {}, w.title),
          h('p', {}, w.blurb),
          h(
            'ol',
            { class: 'flow-steps' },
            ...w.steps.map((id) => {
              const t = TOOL_BY_ID.get(id)!;
              return h('li', {}, h('a', { href: href(`/t/${id}?w=${w.id}`), class: `cat-${t.category}` }, t.title));
            }),
          ),
          h('a', { class: 'btn small', href: href(`/t/${w.steps[0]}?w=${w.id}`) }, 'Start this workflow'),
        ),
      ),
    ),
  );
}

function aboutStrip() {
  return h(
    'section',
    { class: 'about' },
    h('h2', { class: 'section-title' }, 'How it holds together'),
    h(
      'div',
      { class: 'about-grid' },
      h('div', {}, h('h3', {}, 'One engine'), h('p', {}, 'Complex linear algebra, special functions, optimisers and a thin-wire moment-method solver, written once in strict TypeScript and shared by every tool.')),
      h('div', {}, h('h3', {}, 'Runs in your browser'), h('p', {}, 'All sixteen tools calculate in a Web Worker on your device. Nothing you type leaves the page unless you ask the server for a longer search.')),
      h('div', {}, h('h3', {}, 'A real backend'), h('p', {}, 'The same engine runs on Render for 25-second Yagi searches, headless tool runs and a leaderboard the server re-scores itself.')),
      h('div', {}, h('h3', {}, 'Tested against the books'), h('p', {}, '194 unit tests check the answers against textbook examples, closed forms, brute force and Monte Carlo, and 87 browser tests check every page at phone, tablet and desktop widths.')),
    ),
  );
}

function toolsPage() {
  app.append(h('section', { class: 'page-head' }, h('h1', {}, 'All tools'), h('p', {}, 'Grouped the way a signal travels: out of the antenna, along the line, through the receiver, across the path, into bits.')), toolGrid());
}

function workflowsPage() {
  app.append(h('section', { class: 'page-head' }, h('h1', {}, 'Workflows'), h('p', {}, 'Each tool can pass its result to the next one. Follow a workflow, or jump between tools with the "Next" buttons under every result.')), workflowsSection());
}

// --------------------------------------------------------------- methods ---

function methodsPage() {
  const toc = h('nav', { class: 'toc', 'aria-label': 'Methods by tool' });
  const body = h('div', { class: 'methods' });
  for (const c of CATEGORIES) {
    toc.append(h('h3', {}, c.title));
    for (const t of toolsIn(c.id)) {
      toc.append(h('a', { href: href(`/methods/${t.id}`) }, t.title));
      body.append(methodBlock(t));
    }
  }
  app.append(
    h('section', { class: 'page-head' }, h('h1', {}, 'Methods'), h('p', {}, 'What each tool computes, how, where it stops being right, and where to read more.')),
    h('div', { class: 'methods-layout' }, toc, body),
  );
}

function methodBlock(t: ToolDef) {
  return h(
    'article',
    { class: `method cat-${t.category}`, id: `m-${t.id}` },
    h('h2', {}, t.title),
    h('p', { class: 'technique' }, t.technique),
    ...t.method.map((p) => h('p', {}, p)),
    h('h3', {}, 'Limits'),
    h('ul', {}, ...t.limits.map((l) => h('li', {}, l))),
    h('h3', {}, 'References'),
    h('ul', { class: 'refs' }, ...t.references.map((r) => h('li', {}, r))),
    h('a', { class: 'btn small', href: href(`/t/${t.id}`) }, `Open ${t.title}`),
  );
}

// ------------------------------------------------------------------- API ---

function apiPage() {
  const status = h('p', { class: 'api-status' }, 'Checking the server…');
  const code = (s: string) => h('pre', { class: 'code' }, h('code', {}, s));
  app.append(
    h('section', { class: 'page-head' }, h('h1', {}, 'The API'), h('p', {}, 'The engine behind this site also runs as a small JSON service on Render. It is optional: every tool works without it.')),
    h(
      'section',
      { class: 'prose' },
      status,
      h('h2', {}, 'Endpoints'),
      h(
        'ul',
        {},
        h('li', {}, h('code', {}, 'GET /healthz'), ' liveness'),
        h('li', {}, h('code', {}, 'GET /v1/openapi.json'), ' the OpenAPI 3.1 description'),
        h('li', {}, h('code', {}, 'GET /v1/tools'), ' every tool with its input fields and bounds'),
        h('li', {}, h('code', {}, 'POST /v1/tools/{id}/run'), ' run any tool headless'),
        h('li', {}, h('code', {}, 'POST /v1/yagi/optimise'), ' Yagi search with up to 25 s on the server'),
        h('li', {}, h('code', {}, 'GET|POST /v1/leaderboard'), ' the pocket-beam challenge, re-scored by the server'),
      ),
      h('h2', {}, 'Try it'),
      code(`curl -X POST ${API_BASE}/v1/tools/link/run \\\n  -H 'Content-Type: application/json' \\\n  -d '{"freq": 435, "dist": 30, "ptx": 37}'`),
      h('p', {}, 'The free server sleeps after about fifteen idle minutes; the first call can take up to a minute while it wakes. Inputs are checked against the same bounds as the website; requests are limited per client and bodies to 16 KB.'),
    ),
  );
  void wake().then((ok) => (status.textContent = ok ? `The server at ${API_BASE} is awake.` : 'The server is asleep or unreachable right now; the site works without it.'));
}

// ------------------------------------------------------------- tool page ---

function fieldId(f: Field) {
  return `f-${f.key}`;
}

function toolPage(t: ToolDef, query: URLSearchParams) {
  const decoded = decodeInputs(t.fields, query.get('i'));
  let values: Inputs = decoded.values;
  const workflowId = query.get('w');
  const workflow = WORKFLOWS.find((w) => w.id === workflowId);
  const cat = catOf(t.category);
  const errs = h('div', { class: 'form-errors', role: 'alert' });
  const form = h('form', { class: 'tool-form', novalidate: true, onsubmit: (e: Event) => e.preventDefault() });
  const presetSel = h('select', { id: 'preset', 'aria-label': 'Load an example' }, h('option', { value: '' }, 'Load an example…'), ...t.presets.map((p, i) => h('option', { value: String(i) }, p.name)));
  const status = h('p', { class: 'run-status', role: 'status', 'aria-live': 'polite' }, '');
  const out = h('div', { class: 'results', 'aria-live': 'off' });
  const runBtn = h('button', { type: 'button', class: 'btn primary', id: 'run' }, t.id === 'yagi' ? 'Run the search' : 'Calculate');
  const shareBtn = h('button', { type: 'button', class: 'chip', id: 'share' }, 'Copy link');
  const jsonBtn = h('button', { type: 'button', class: 'chip', id: 'export-json', disabled: true }, 'JSON');
  const csvBtn = h('button', { type: 'button', class: 'chip', id: 'export-csv', disabled: true }, 'CSV');
  let lastResult: ToolResult | null = null;
  let view: PatternView | null = null;
  onLeave(() => view?.dispose());

  const head = h(
    'section',
    { class: `tool-head cat-${t.category}` },
    h('p', { class: 'crumbs' }, h('a', { href: '#/' }, 'Lobeworks'), ' / ', h('a', { href: '#/tools' }, cat.title)),
    h('h1', {}, t.title),
    h('p', { class: 'problem' }, t.problem),
    h('p', { class: 'technique' }, t.technique),
    workflow ? workflowBar(workflow, t.id) : null,
  );
  if (decoded.problems.length && query.get('i')) {
    head.append(h('p', { class: 'notice' }, `Some values in the link were ignored: ${decoded.problems.slice(0, 3).join('; ')}.`));
  }

  const controls = h('div', { class: 'form-actions' }, runBtn, shareBtn, jsonBtn, csvBtn);
  const panel = h('aside', { class: 'panel' }, h('div', { class: 'preset-row' }, presetSel), form, errs, controls, status);
  if (t.id === 'yagi') panel.append(yagiServerPanel(() => values, (r) => show(r, true)));
  const wide = t.fields.some((f) => f.kind === 'table' && f.columns.length >= 5);
  const layout = h('div', { class: `tool-layout${wide ? ' wide' : ''}` }, panel, out);
  app.append(head, layout, h('section', { class: 'tool-method' }, methodBlock(t)));

  function buildForm() {
    clear(form);
    for (const f of t.fields) form.append(fieldControl(f, values[f.key]!, (v) => {
      values = { ...values, [f.key]: v };
      changed();
    }));
  }

  let timer = 0;
  const auto = t.id !== 'yagi';
  function changed() {
    const { problems } = validateInputs(t.fields, values, 'lenient');
    clear(errs);
    if (problems.length) {
      errs.append(h('ul', {}, ...problems.map((p) => h('li', {}, p))));
      return;
    }
    history.replaceState(null, '', shareUrl());
    if (auto) {
      clearTimeout(timer);
      timer = window.setTimeout(run, 350);
    }
  }

  function shareUrl() {
    const token = encodeInputs(t.fields, values);
    const qs = new URLSearchParams();
    if (token) qs.set('i', token);
    if (workflow) qs.set('w', workflow.id);
    const s = qs.toString();
    return `#/t/${t.id}${s ? '?' + s : ''}`;
  }

  let runSeq = 0;
  async function run() {
    const mine = ++runSeq;
    const { problems } = validateInputs(t.fields, values, 'lenient');
    if (problems.length) return;
    runBtn.disabled = true;
    status.textContent = t.id === 'yagi' ? `Searching for ${values.budget} s…` : 'Calculating…';
    out.classList.add('busy');
    const r = await runTool(t.id, values);
    if (mine !== runSeq) return;
    runBtn.disabled = false;
    out.classList.remove('busy');
    if (!r.ok || !r.result) {
      status.textContent = '';
      clear(out);
      out.append(h('div', { class: 'error-card' }, h('h2', {}, 'No answer for these inputs'), h('p', {}, r.error ?? 'Something went wrong.'), ...(r.problems ?? []).map((p) => h('p', {}, p))));
      return;
    }
    status.textContent = `Done in ${r.ms < 1000 ? `${Math.round(r.ms)} ms` : `${(r.ms / 1000).toFixed(1)} s`}, on this device.`;
    show(r.result, false);
  }

  function show(res: ToolResult, fromServer: boolean) {
    lastResult = res;
    document.dispatchEvent(new CustomEvent('lobeworks:result', { detail: { id: t.id, outputs: res.outputs } }));
    jsonBtn.disabled = false;
    csvBtn.disabled = false;
    view?.dispose();
    view = null;
    clear(out);
    if (fromServer) out.append(h('p', { class: 'notice server' }, 'Computed on the Lobeworks server with the longer search.'));
    out.append(h('div', { class: 'metrics' }, ...res.metrics.map((m) => h('div', { class: 'metric' }, h('span', { class: 'm-label' }, m.label), h('strong', { class: 'm-value' }, m.value, m.unit ? h('small', {}, ` ${m.unit}`) : null), m.hint ? h('span', { class: 'm-hint' }, m.hint) : null))));
    if (res.pattern) {
      const stage = h('div', { class: 'stage3d' });
      const pngBtn = h('button', { type: 'button', class: 'chip small', onclick: () => {
        const url = view?.png();
        if (url) download(`${t.id}-pattern-3d.png`, dataUrlToBlob(url));
      } }, 'PNG');
      out.append(h('figure', { class: 'chart chart-3d' }, h('figcaption', {}, '3D radiation pattern (30 dB range), wires coloured by current'), stage, pngBtn));
      requestAnimationFrame(() => {
        view = createPatternView(stage, { autoRotate: false });
        if (res.pattern) view?.update(res.pattern);
      });
    }
    if (res.warnings.length) out.append(h('div', { class: 'warnings' }, h('h2', {}, 'Limits and warnings'), h('ul', {}, ...res.warnings.map((w) => h('li', {}, w)))));
    out.append(h('div', { class: 'charts' }, ...res.charts.map((c) => chartCard(c, (svg, title) => void svgToPng(svg, `${t.id}-${slug(title)}.png`)))));
    if (res.steps.length) out.append(h('section', { class: 'steps' }, h('h2', {}, 'Worked steps'), h('ol', {}, ...res.steps.map((s) => h('li', {}, s)))));
    for (const tb of res.tables) {
      out.append(
        h(
          'section',
          { class: 'table-card' },
          h('h2', {}, tb.title),
          h('div', { class: 'table-scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ...tb.columns.map((c) => h('th', { scope: 'col' }, c)))), h('tbody', {}, ...tb.rows.slice(0, 200).map((r) => h('tr', {}, ...r.map((v) => h('td', {}, String(v)))))))),
        ),
      );
    }
    if (t.chains?.length) {
      const nexts = t.chains.map((ch) => {
        const target = TOOL_BY_ID.get(ch.to)!;
        let mapped: Inputs = {};
        try {
          mapped = ch.map(res.outputs);
        } catch {
          return null;
        }
        const merged = validateInputs(target.fields, mapped, 'lenient').values;
        const token = encodeInputs(target.fields, merged);
        const qs = new URLSearchParams();
        if (token) qs.set('i', token);
        if (workflow && workflow.steps.includes(ch.to)) qs.set('w', workflow.id);
        const inFlow = workflow && workflow.steps[workflow.steps.indexOf(t.id) + 1] === ch.to;
        return h('a', { class: `next cat-${target.category}${inFlow ? ' in-flow' : ''}`, href: `#/t/${ch.to}${qs.toString() ? '?' + qs.toString() : ''}` }, h('span', {}, ch.label), h('strong', {}, `${target.title} →`));
      });
      out.append(h('section', { class: 'chains' }, h('h2', {}, 'Next'), h('div', { class: 'next-list' }, ...nexts)));
    }
  }

  presetSel.addEventListener('change', () => {
    const p = t.presets[Number(presetSel.value)];
    if (!p) return;
    values = validateInputs(t.fields, p.values, 'lenient').values;
    buildForm();
    changed();
    if (!auto) void run();
    presetSel.value = '';
  });
  runBtn.addEventListener('click', () => void run());
  shareBtn.addEventListener('click', async () => {
    const url = location.href.split('#')[0] + shareUrl();
    try {
      await navigator.clipboard.writeText(url);
      shareBtn.textContent = 'Link copied';
    } catch {
      shareBtn.textContent = 'Link is in the address bar';
    }
    setTimeout(() => (shareBtn.textContent = 'Copy link'), 1800);
  });
  jsonBtn.addEventListener('click', () => lastResult && download(`${t.id}.json`, new Blob([toJson(t.id, values, lastResult)], { type: 'application/json' })));
  csvBtn.addEventListener('click', () => lastResult && download(`${t.id}.csv`, new Blob([toCsv(lastResult)], { type: 'text/csv' })));

  buildForm();
  void run();
}

function dataUrlToBlob(url: string): Blob {
  const [meta, b64] = url.split(',');
  const bin = atob(b64 ?? '');
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: /data:([^;]+)/.exec(meta ?? '')?.[1] ?? 'application/octet-stream' });
}

function workflowBar(w: (typeof WORKFLOWS)[number], current: string) {
  return h(
    'nav',
    { class: 'workflow-bar', 'aria-label': `Workflow: ${w.title}` },
    h('span', { class: 'wf-title' }, w.title),
    h(
      'ol',
      {},
      ...w.steps.map((id, i) => {
        const t = TOOL_BY_ID.get(id)!;
        return h('li', { class: id === current ? 'current' : '' }, h('span', { class: 'n' }, String(i + 1)), id === current ? h('strong', {}, t.title) : h('span', {}, t.title));
      }),
    ),
  );
}

function fieldControl(f: Field, value: Inputs[string], onChange: (v: Inputs[string]) => void): HTMLElement {
  const id = fieldId(f);
  const help = f.help ? h('p', { class: 'help', id: `${id}-help` }, f.help) : null;
  if (f.kind === 'number') {
    const input = h('input', { id, type: 'number', inputmode: 'decimal', min: String(f.min), max: String(f.max), step: String(f.step ?? (f.integer ? 1 : 'any')), value: String(value), 'aria-describedby': help ? `${id}-help` : undefined });
    input.addEventListener('input', () => onChange(input.value === '' ? NaN : Number(input.value)));
    return h('div', { class: 'field' }, h('label', { for: id }, f.label, f.unit ? h('span', { class: 'unit' }, f.unit) : null), input, help);
  }
  if (f.kind === 'select') {
    const sel = h('select', { id }, ...f.options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
    sel.addEventListener('change', () => onChange(sel.value));
    return h('div', { class: 'field' }, h('label', { for: id }, f.label), sel, help);
  }
  return tableControl(f, value as number[][], onChange, help);
}

function tableControl(f: TableField, rows0: number[][], onChange: (v: number[][]) => void, help: HTMLElement | null) {
  let rows = rows0.map((r) => r.slice());
  const wrap = h('fieldset', { class: 'field table-field' }, h('legend', {}, f.label), help);
  const scroll = h('div', { class: 'table-scroll' });
  const add = h('button', { type: 'button', class: 'chip small' }, '+ Row');
  wrap.append(scroll, add);
  const draw = () => {
    clear(scroll);
    const table = h('table', { class: 'edit-table' });
    table.append(h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '#'), ...f.columns.map((c) => h('th', { scope: 'col' }, c.label, c.unit ? h('span', { class: 'unit' }, c.unit) : null)), h('th', { scope: 'col' }, h('span', { class: 'sr' }, 'Remove')))));
    const tb = h('tbody');
    rows.forEach((r, ri) => {
      const tr = h('tr', {}, h('th', { scope: 'row' }, String(ri + 1)));
      f.columns.forEach((c, ci) => {
        const inp = h('input', { type: 'number', inputmode: 'decimal', value: String(r[ci]), min: String(c.min), max: String(c.max), step: String(c.step ?? (c.integer ? 1 : 'any')), 'aria-label': `${f.label} row ${ri + 1} ${c.label}` });
        inp.addEventListener('input', () => {
          rows[ri]![ci] = inp.value === '' ? NaN : Number(inp.value);
          onChange(rows.map((x) => x.slice()));
        });
        tr.append(h('td', {}, inp));
      });
      const del = h('button', { type: 'button', class: 'del', 'aria-label': `Remove row ${ri + 1}`, disabled: rows.length <= f.minRows }, '×');
      del.addEventListener('click', () => {
        rows.splice(ri, 1);
        draw();
        onChange(rows.map((x) => x.slice()));
      });
      tr.append(h('td', {}, del));
      tb.append(tr);
    });
    table.append(tb);
    scroll.append(table);
    add.toggleAttribute('disabled', rows.length >= f.maxRows);
  };
  add.addEventListener('click', () => {
    const last = rows[rows.length - 1] ?? f.default[0]!;
    rows.push(last.slice());
    draw();
    onChange(rows.map((x) => x.slice()));
  });
  draw();
  return wrap;
}

// --------------------------------------------------------- server panel ---

function yagiServerPanel(getValues: () => Inputs, show: (r: ToolResult) => void) {
  const budget = h('input', { type: 'number', id: 'server-budget', min: '5', max: '25', step: '1', value: '20' });
  const btn = h('button', { type: 'button', class: 'btn', id: 'server-run' }, 'Search longer on the server');
  const msg = h('p', { class: 'run-status', role: 'status', 'aria-live': 'polite' });
  btn.addEventListener('click', async () => {
    const b = Math.max(5, Math.min(25, Number(budget.value) || 20));
    btn.disabled = true;
    msg.textContent = 'Waking the server if it is asleep (up to a minute), then searching…';
    try {
      const r = await post('/v1/yagi/optimise', { ...getValues(), budget: b });
      if (r.status === 200) {
        show((r.body as { result: ToolResult }).result);
        msg.textContent = `Server search finished (${b} s budget).`;
      } else msg.textContent = `The server said: ${String((r.body as { error?: string })?.error ?? r.status).slice(0, 160)}`;
    } catch (e) {
      msg.textContent = e instanceof Error ? e.message : 'The server could not be reached.';
    } finally {
      btn.disabled = false;
    }
  });
  const board = h('ol', { class: 'board' });
  const boardMsg = h('p', { class: 'help' }, 'Loading the board when the server is awake…');
  const name = h('input', { type: 'text', id: 'board-name', maxlength: '24', placeholder: 'Your name', pattern: '[A-Za-z0-9 _.\\-]{2,24}', autocomplete: 'nickname' });
  const submit = h('button', { type: 'button', class: 'btn small', id: 'board-submit' }, 'Submit the current design');
  const loadBoard = async () => {
    try {
      const r = await get('/v1/leaderboard');
      const body = r.body as { challenge: { rules: string }; entries: { name: string; gainDbi: number; fb: number; swr: number }[] };
      boardMsg.textContent = body.challenge.rules;
      clear(board);
      for (const e of body.entries) board.append(h('li', {}, h('span', {}, e.name), h('strong', {}, `${e.gainDbi.toFixed(2)} dBi`), h('small', {}, `F/B ${e.fb.toFixed(0)} dB · SWR ${e.swr.toFixed(2)}`)));
    } catch {
      boardMsg.textContent = 'The leaderboard lives on the server, which is asleep or unreachable right now.';
    }
  };
  submit.addEventListener('click', async () => {
    const v = getValues();
    const last = lastYagiDesign;
    if (!last || v.elements !== 3) {
      boardMsg.textContent = 'Run a three-element search at 144.3 MHz (the first example) first; the challenge is for that beam.';
      return;
    }
    submit.disabled = true;
    try {
      const r = await post('/v1/leaderboard', { name: name.value.trim(), lengths: last.lengths, positions: last.positions });
      const b = r.body as { accepted?: boolean; reason?: string; rank?: number; error?: string; details?: string[] };
      boardMsg.textContent = b.accepted ? `On the board at #${b.rank}. The server scored it itself.` : `Not placed: ${b.reason ?? b.details?.join('; ') ?? b.error ?? r.status}`;
      await loadBoard();
    } catch (e) {
      boardMsg.textContent = e instanceof Error ? e.message : 'Could not submit.';
    } finally {
      submit.disabled = false;
    }
  });
  const details = h('details', { class: 'board-wrap' }, h('summary', {}, 'Pocket-beam leaderboard'), boardMsg, board, h('div', { class: 'board-form' }, h('label', { for: 'board-name', class: 'sr' }, 'Name'), name, submit));
  details.addEventListener('toggle', () => {
    if (details.open) void loadBoard();
  });
  return h('div', { class: 'server-panel' }, h('h2', {}, 'On the server'), h('label', { for: 'server-budget' }, 'Search time', h('span', { class: 'unit' }, 's')), budget, btn, msg, details);
}

let lastYagiDesign: { lengths: number[]; positions: number[] } | null = null;
document.addEventListener('lobeworks:result', ((e: CustomEvent<{ id: string; outputs: Record<string, number> }>) => {
  if (e.detail.id !== 'yagi') return;
  const o = e.detail.outputs;
  const n = o.n ?? 0;
  if (n !== 3) {
    lastYagiDesign = null;
    return;
  }
  lastYagiDesign = { lengths: [o.L1!, o.L2!, o.L3!].map((v) => Number(v.toFixed(4))), positions: [o.X1!, o.X2!, o.X3!].map((v) => Number(v.toFixed(4))) };
}) as EventListener);

// ---------------------------------------------------------------- router ---

function route() {
  for (const d of disposers) d();
  disposers = [];
  resetWorker();
  clear(app);
  const raw = location.hash.slice(1) || '/';
  const [path, qs] = raw.split('?') as [string, string | undefined];
  const query = new URLSearchParams(qs ?? '');
  const parts = path.split('/').filter(Boolean);
  let title = 'Lobeworks: an open radio-frequency lab';
  if (parts[0] === 't' && parts[1] && TOOL_BY_ID.has(parts[1])) {
    const t = TOOL_BY_ID.get(parts[1])!;
    title = `${t.title} · Lobeworks`;
    toolPage(t, query);
  } else if (parts[0] === 'tools') {
    title = 'All tools · Lobeworks';
    toolsPage();
  } else if (parts[0] === 'workflows') {
    title = 'Workflows · Lobeworks';
    workflowsPage();
  } else if (parts[0] === 'methods') {
    title = 'Methods · Lobeworks';
    methodsPage();
    if (parts[1]) requestAnimationFrame(() => document.getElementById(`m-${parts[1]}`)?.scrollIntoView());
  } else if (parts[0] === 'api') {
    title = 'API · Lobeworks';
    apiPage();
  } else if (parts.length) {
    app.append(h('section', { class: 'page-head' }, h('h1', {}, 'Nothing on this frequency'), h('p', {}, 'That page does not exist. '), h('a', { class: 'btn', href: '#/' }, 'Back to the lab')));
  } else hub();
  document.title = title;
  if (!(parts[0] === 'methods' && parts[1])) window.scrollTo(0, 0);
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.nav a')) a.toggleAttribute('aria-current', `#/${parts[0] ?? ''}` === a.getAttribute('href'));
  app.focus({ preventScroll: true });
}

header();
window.addEventListener('hashchange', route);
route();
// Warm the free server in the background so it is awake by the time anyone needs it.
setTimeout(() => void wake(), 2500);
