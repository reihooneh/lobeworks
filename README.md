# Lobeworks

**An open radio-frequency lab: sixteen working tools on one tested electromagnetics engine, from a piece of wire to a bit that arrives.**

[![CI](https://github.com/reihooneh/lobeworks/actions/workflows/ci.yml/badge.svg)](https://github.com/reihooneh/lobeworks/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Node](https://img.shields.io/badge/API-Node%2022%20on%20Render-46e3b7)
![three.js](https://img.shields.io/badge/three.js-0.170-111)
![Licence](https://img.shields.io/badge/licence-MIT-ff4f2e)

**Live:** https://reihooneh.github.io/lobeworks/ · **API:** https://lobeworks-api.onrender.com ([OpenAPI](https://lobeworks-api.onrender.com/v1/openapi.json)) · **How it works:** [HOW-IT-WORKS.md](HOW-IT-WORKS.md)

![Lobeworks hub with a live 3D Yagi pattern](docs/hub.png)

## Why I built this

Every radio link is a chain: an antenna turns current into a field, a cable and a matching network decide how much power gets there, the path over the ground takes its share, the receiver adds noise, and the modem turns what is left into bits. The tools for each link in that chain exist, but they live apart: an antenna simulator here, a Smith-chart app there, a link-budget spreadsheet, an error-rate table in a textbook. Numbers get copied by hand between them, and nobody sees the whole chain.

Lobeworks puts the chain in one place. A Yagi designed by a real moment-method solver hands its feed impedance to the matching designer and its gain to the link budget; the path profile hands its diffraction loss on; the receiver cascade hands on its noise figure; the link budget hands its Eb/N0 to the bit-error-rate explorer. Every tool shows its inputs, the answer, the method with formulas, worked steps with the real numbers, and where it stops being right.

## The tools

| Category | Tool | The problem it solves | Technique |
|---|---|---|---|
| Antennas | [Wire antenna solver](https://reihooneh.github.io/lobeworks/#/t/wire) | What will this antenna I can build from wire actually do? | Method of moments (thin-wire EFIE), LU solve, far-field integration |
| Antennas | [Yagi–Uda designer & optimiser](https://reihooneh.github.io/lobeworks/#/t/yagi) | Which element lengths and spacings give the most gain, the cleanest front-to-back and a usable SWR on the boom I have? | Differential evolution over element lengths and spacings, every candidate solved by the method of moments at three frequencies |
| Antennas | [Phased array & Dolph–Chebyshev synthesis](https://reihooneh.github.io/lobeworks/#/t/array) | How do I steer a beam with N elements and keep the sidelobes below a chosen level? | Array factor with progressive phase, exact Dolph–Chebyshev weights by inverse DFT, numerical directivity over the sphere |
| Lines & matching | [Transmission line & cable loss](https://reihooneh.github.io/lobeworks/#/t/tline) | What does the radio actually see at the end of this cable, and how much power is lost? | Lossy telegrapher line Z_in = Z0 (Z_L + Z0 tanh γl)/(Z0 + Z_L tanh γl), fitted cable loss, mismatch loss |
| Lines & matching | [Matching network designer](https://reihooneh.github.io/lobeworks/#/t/lmatch) | Make an antenna's impedance look like 50 Ω to the radio. | Exact L-section solutions, Pi/T by virtual resistance, E24 rounding, ABCD sweep of the real network |
| Lines & matching | [Stubs & transformers](https://reihooneh.github.io/lobeworks/#/t/stub) | Match with pieces of line only (PCB or coax), no lumped parts. | Single shunt stub, quarter-wave, binomial and Chebyshev multisection transformers, checked by ABCD cascade |
| Lines & matching | [Microstrip line calculator](https://reihooneh.github.io/lobeworks/#/t/microstrip) | How wide should a PCB trace be for 50 Ω on my board? | Hammerstad–Jensen analysis, Kirschning–Jansen dispersion, Brent synthesis, Pucel/Wheeler conductor loss |
| Filters & receivers | [LC filter designer](https://reihooneh.github.io/lobeworks/#/t/filter) | Design a low-pass, high-pass or band-pass filter that keeps out a neighbouring signal, using parts you can buy. | Lowpass prototype g-values, frequency transformation, ABCD sweep and tolerance Monte Carlo |
| Filters & receivers | [Receiver chain calculator](https://reihooneh.github.io/lobeworks/#/t/cascade) | Where does my receiver's noise and distortion come from, and what is the weakest signal it hears? | Friis noise cascade, IP3 cascade, sensitivity and SFDR, checked by a two-tone cubic simulation |
| Filters & receivers | [Mixer spur & image finder](https://reihooneh.github.io/lobeworks/#/t/spur) | Which harmonics of the oscillator and the signal mix into my IF, and should the LO be above or below the signal? | Exhaustive m×n product enumeration solved as exact intervals, weighted by typical mixer suppression |
| Propagation | [Link budget & fade margin](https://reihooneh.github.io/lobeworks/#/t/link) | Will my link work, and how often will it drop out? | Friis free-space loss, kTB·NF noise floor, fade margin, Rayleigh and Rice outage (Marcum Q) checked by seeded Monte Carlo |
| Propagation | [Path profile & diffraction](https://reihooneh.github.io/lobeworks/#/t/terrain) | Is there a hill in the way, and how much signal does it cost? | Earth bulge with effective k, first Fresnel zone clearance, Deygout multiple knife-edge diffraction (ITU-R P.526) with Bullington for comparison |
| Propagation | [Two-ray ground reflection](https://reihooneh.github.io/lobeworks/#/t/multipath) | Why does signal strength go up and down with distance or antenna height near the ground? | Direct plus ground-reflected ray with the complex Fresnel coefficient of real ground, breakpoint, numerically located nulls and height gain |
| Propagation | [HF skywave ray tracer](https://reihooneh.github.io/lobeworks/#/t/skywave) | On shortwave, which frequency gets from here to there off the ionosphere, and where is the skip zone? | RK4 ray tracing through a spherical Chapman or quasi-parabolic layer; bisection for skip distance and MUF |
| Signals | [Bit error rate explorer](https://reihooneh.github.io/lobeworks/#/t/ber) | How many decibels does my modem need for a given error rate, and what does the choice of modulation cost? | Exact Gray-coded BER in AWGN and Rayleigh fading, checked by seeded Monte Carlo with Wilson intervals; Brent root finding |
| Signals | [Bandpass sampling planner](https://reihooneh.github.io/lobeworks/#/t/bpsamp) | For an SDR, which ADC sample rates capture a band directly without aliasing, and where does the band land? | Vaughan–Scott–White sampling zones with guard bands, spectrum folding, brute-force alias check, quantisation + jitter SNR |

**Workflows** (each tool's result becomes the next tool's input, in the URL):

- *From a beam to bits:* Yagi optimiser → matching network → link budget → bit error rate
- *Over the hill:* path profile → link budget → bit error rate
- *Build a front end:* LC filter → receiver chain → link budget → bit error rate
- *Down the cable:* wire antenna → transmission line → matching network

**Across the suite:** a hub with categories, instant search (press `/`), every input encoded in a shareable URL, CSV / JSON / PNG export (including the 3D view), named examples for every tool, a methods page with references, and a 3D radiation pattern you can turn.

## Screenshots

| | |
|---|---|
| ![Yagi optimiser with 3D pattern and convergence](docs/yagi.png) | ![Path profile with Fresnel zone and Deygout edges](docs/terrain.png) |
| ![Matching network on a Smith chart](docs/lmatch.png) | ![HF ray fan through the ionosphere](docs/skywave.png) |
| ![Bit error rate: theory and Monte Carlo](docs/ber.png) | ![Link budget on a phone](docs/phone.png) |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Hub, tool pages, SVG charts, three.js view"] -->|postMessage| W["Web Worker: the engine"]
  end
  subgraph Engine["Engine (strict TypeScript, shared)"]
    core["core: complex LU, special functions, optimisers, validation"]
    em["em: thin-wire method of moments, far field, Yagi search"]
    tools["16 tools: pure functions + declared inputs"]
    core --> em --> tools
    core --> tools
  end
  W --- Engine
  Pages["GitHub Pages (static site)"] -->|HTML, JS, fonts| UI
  UI -->|"optional: long Yagi search, leaderboard"| API["Render API (Node 22)<br/>lobeworks-api.onrender.com"]
  API --- Engine
  API --> WT["worker_threads: one job each, killed on timeout"]
  API --> LB[("leaderboard.json<br/>(ephemeral disk)")]
```

The site is static and does every calculation in a Web Worker, so it works even when the free Render instance is asleep. The API runs the same engine for work a browser should not have to do: a 25-second Yagi search, headless runs of any tool, and a leaderboard whose scores the server computes itself.

**Design: Neo-Brutalism** on a radio-dial cream background: 3 px ink borders, hard offset shadows, flat spectrum colours with one band per category (antennas red, lines cobalt, receivers yellow, propagation green, signals violet), wide display type (Unbounded), Work Sans for text and Martian Mono for numbers, all self-hosted.

## Stack

TypeScript (strict, no framework) · esbuild · three.js 0.170 (bundled, self-hosted) · Web Workers · Node 22 `node:http` + `worker_threads` on Render (free plan, Singapore) · Vitest · Playwright 1.63 · GitHub Actions → GitHub Pages · fonts from @fontsource (SIL OFL).

## Run it

```bash
npm ci
npm run build && npm run serve      # site on http://localhost:4173/lobeworks/
npm run build:server && npm start   # API on http://localhost:10000 (ALLOWED_ORIGINS, DATA_DIR, PORT)
```

## Tests

```bash
npm run typecheck
npm test          # 194 unit and API tests
npm run e2e       # 87 browser tests: every page and tool at 390, 820 and 1440 px
```

The unit tests check answers against published values: the half-wave dipole (2.15 dBi; R → 73 Ω as the wire thins), a monopole at half the dipole's impedance, power balance of the moment-method solver to 0.1 %, Pozar's worked examples for L-networks, stubs and Chebyshev transformers, Pozar's filter g-value tables, the Croft–Hoogasian closed form for skywave ranges, Shannon's −1.59 dB, and brute-force or Monte Carlo cross-checks wherever a closed form is missing. The browser tests fail on overlapping text or controls, sideways scrolling, SVG text outside its chart, console errors, requests to any host other than the site and its API, and a missing or weakened CSP.

## Security

A strict Content-Security-Policy (no inline code, `connect-src` limited to the site and its API), no trackers, every input bounded and validated (including values decoded from shared URLs), text only ever inserted with `textContent`. The API validates every body against the same declarations, caps bodies at 16 KB, rate-limits per client, runs each job in its own worker thread with a timeout, allows CORS only from `https://reihooneh.github.io`, and logs structured JSON with hashed client addresses. See [SECURITY.md](SECURITY.md).

## Prior work

Pieces of this exist elsewhere: NEC-2 and its browser ports for wire antennas, many RF calculator apps, MATLAB's Antenna and RF toolboxes. Lobeworks' own angle is the chain: one engine, sixteen tools that hand results to each other, every step shown, and a public leaderboard the server scores itself.

## Roadmap

- Lossy conductors and real ground (Sommerfeld–Norton) in the wire solver
- Frequency-swept Yagi optimisation on the server with a Pareto front of gain against bandwidth
- Touchstone (.s2p) import for the receiver chain and the matching designer
- A coaxial-trap and loading-coil designer built on the wire solver's lumped loads

## Licence

MIT © 2026 Reihaneh Rahmati. Fonts under the SIL Open Font License.
