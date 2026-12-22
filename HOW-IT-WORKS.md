# How Lobeworks works

This is the guide I would want before an interview about the project: how the pieces fit, what each tool really computes, why some work runs in the browser and some on the server, and the questions worth being ready for.

**Start with [The moment-method solver](#the-moment-method-solver-wire-antenna-solver).** It is the engine under three tools and the API, and the idea behind it (turn a field equation into a matrix, then solve it) is the one most worth explaining well.

## Architecture

```
src/
  core/        maths shared by everything (no DOM, no Node APIs)
    complex.ts     complex numbers, reflection coefficient, SWR
    linalg.ts      dense complex LU with partial pivoting, real solver
    special.ts     erfc, Q and Q⁻¹, Marcum Q1, Bessel I0, Gauss–Legendre, Chebyshev, ITU knife edge
    optimise.ts    Brent, golden section, Nelder–Mead, differential evolution
    rng.ts         seeded mulberry32 + Box–Muller, Wilson interval
    validate.ts    one validator for forms, shared URLs and the API
    linekit.ts     ABCD cascades, stable line input impedance, Smith-chart arcs
  em/
    wire.ts        thin-wire method of moments, junctions, image ground, far field
    analyse.ts     impedance, SWR, gain, F/B, pattern cuts and the 3D grid
    yagi.ts        Yagi geometry, scoring and the differential-evolution search
  tools/
    types.ts       the ToolDef contract: fields, presets, run(), method, limits, references, chains
    registry.ts    the sixteen tools and four workflows
    <tool>.ts      one pure function per tool, plus its declarations
  web/
    main.ts        router, hub, tool pages, methods, API page
    worker.ts      runs every calculation off the main thread
    charts.ts      one SVG renderer for xy, polar, Smith and bar charts
    pattern3d.ts   three.js radiation pattern
    share.ts       inputs ↔ base64url in the URL hash
    api.ts         Render client with a "waking the server" state
server/
  app.ts           routes, validation, CORS, rate limits, errors, logging
  jobs.ts          one worker thread per job, killed on timeout
  compute.ts       the CPU work (shared with tests through InlineJobs)
  leaderboard.ts   the pocket-beam challenge, scored by the server
  openapi.ts       the OpenAPI 3.1 document
tests/unit         Vitest: maths, every tool, the API
tests/e2e          Playwright: every page and tool at three widths
```

The key decision is the **tool contract** in `src/tools/types.ts`. A tool is a pure function `run(inputs) → result` plus declarations: its fields with bounds, named presets, its method, limits and references, and `chains` that map its outputs to another tool's inputs. Everything else is generic: the form builder, the validator, the URL encoder, the exporters, the API's `/v1/tools/{id}/run` and its OpenAPI document. Adding a seventeenth tool means writing one file and one line in the registry.

A result is data, not markup: metrics, worked steps, declarative charts (`xy`, `polar`, `smith`, `bar`), tables, warnings, named outputs and an optional 3D pattern. That is why the same result can be drawn by the page, exported as CSV or returned by the API.

## Key concepts, tool by tool

### The moment-method solver (Wire antenna solver)

A wire antenna is defined by its currents; once you know them, the impedance and the pattern follow. The currents are unknown, so the wires are cut into short segments and the current is described by one number per node: a small pulse that runs from the middle of one segment, through the node, to the middle of the next. Where current changes, charge builds up (continuity), so each pulse also places a minus charge on its first segment and a plus charge on its second.

The physical rule is that the total electric field along a perfect conductor is zero, except across the 1 V gap at the feed. The field each pulse makes has a vector-potential part (from the current) and a scalar-potential part (from the charge). Requiring the rule along every pulse's path gives one equation per unknown, a dense complex matrix `Z I = V`. Each entry needs the Green's function `e^{−jkR}/(4πR)` averaged over a segment; the thin-wire "reduced kernel" puts the source on the wire axis and the observer on its surface, `R = √(|r − r′|² + a²)`. The `1/R` part is integrated exactly (`asinh`) and the smooth remainder with 8-point Gauss–Legendre. Junctions are free: any node where several segments meet gets one pulse per extra segment. A perfect ground adds a mirror image of every wire. LU decomposition solves the system.

The far field adds up every current element with its phase; gain is `4πU / P_in`. The tests check the classic results and, more usefully, that the radiated power integrated over the sphere equals the input power: an error almost anywhere in the solver breaks that.

*References:* Harrington, *Field Computation by Moment Methods* (1968) ch. 4; Balanis, *Antenna Theory* ch. 8; the NEC-2 manual.

### Yagi–Uda designer & optimiser

A Yagi has a handful of numbers (element lengths and gaps) and a goal that trades gain against front-to-back ratio and SWR. The score of a design needs three full moment-method solves (centre and ±1.5 % for bandwidth). Differential evolution searches the space: each candidate is a mutation of the best design plus the difference of two random ones, crossed over with its parent, and kept if it scores better. The boom limit is met by construction (gaps are squeezed proportionally, never below 0.08 λ), so no candidate is wasted. The population is seeded with a textbook design, so even a short search starts from something sensible. *Ref:* Jones & Joines, IEEE TAP 1997; Storn & Price 1997.

### Phased array & Dolph–Chebyshev synthesis

An array's pattern is the element pattern times the array factor `Σ wₙ e^{jn(kd sinθ + β)}`; the progressive phase β steers the beam. Dolph showed that mapping the array factor onto a Chebyshev polynomial gives the narrowest beam for a given sidelobe level, with every sidelobe exactly equal. The weights come from sampling `T_{N−1}(x₀ cos(πk/N))` and an inverse DFT. Grating lobes appear when `d/λ ≥ 1/(1 + |sin θ₀|)`. *Ref:* Dolph, Proc. IRE 1946; Balanis §6.8.

### Transmission line & cable loss

A cable transforms impedance: `Z_in = Z₀ (Z_L + Z₀ tanh γl) / (Z₀ + Z_L tanh γl)`, with `γ = α + jβ`. Loss per metre follows `α(f) = k₁√f + k₂f` (skin effect plus dielectric), fitted to typical datasheet values. Mismatch makes loss worse because power bounces back and forth. On the Smith chart the line is a spiral toward the centre. *Ref:* Pozar §2.3, §2.7.

### Matching network designer

Two reactive parts can match any load to any resistance: one moves the impedance onto the right circle, the other cancels what is left. There are up to four exact L solutions; Pi and T networks add a third part to choose the bandwidth through a "virtual resistance". Values are rounded to E24 parts and the network you would actually build is swept as a chain of ABCD matrices to find the −10 dB bandwidth. *Ref:* Pozar §5.1 (Example 5.1); Bowick ch. 4.

### Stubs & transformers

Matching with line only: a shunt stub placed where the admittance's real part is `1/Z₀`, or a chain of quarter-wave sections whose small reflections cancel. Binomial transformers make the response maximally flat; Chebyshev transformers trade ripple for bandwidth by setting the reflection coefficients from `T_N(sec θₘ cos θ)`. The realised response is checked by an ABCD cascade. *Ref:* Pozar §5.2, §5.4–5.7.

### Microstrip line calculator

Hammerstad and Jensen's fitted formulas give `Z₀` and the effective permittivity of a trace over a ground plane, with Kirschning–Jansen dispersion at higher frequencies. Width for a target impedance is found by Brent's method on the analysis formula, so synthesis and analysis always agree. *Ref:* Hammerstad & Jensen 1980; Kirschning & Jansen 1982.

### LC filter designer

Every classic ladder filter starts from a normalised low-pass prototype (the g-values: closed form for Butterworth, a recursion for Chebyshev), then is scaled in impedance and frequency, or transformed to high-pass or band-pass. Parts are rounded to E12/E24 and a seeded Monte Carlo of component tolerances gives the spread of the response and the yield against your stop-band spec. *Ref:* Pozar §8.3–8.4; Matthaei, Young & Jones.

### Receiver chain calculator

Friis: the first stage's noise figure matters most, later stages are divided by the gain before them. Third-order intercepts cascade the other way (gain before a stage makes it overload sooner). Sensitivity is `−174 dBm/Hz + 10 log B + NF`; spurious-free dynamic range is `⅔(IIP3 − MDS)`. A two-tone time-domain simulation through cubic stages checks the IM3 formula. *Ref:* Friis 1944; Pozar ch. 10.

### Mixer spur & image finder

A mixer makes every `|m·f_LO ± n·f_RF|`. For each product the tool solves exactly which tuned frequencies put it inside the IF passband (intervals, not a sweep), weights it by typical mixer suppression for its order, and compares putting the oscillator above or below the signal. *Ref:* Henderson, WJ Tech-note 1983.

### Link budget & fade margin

Received power = EIRP − free-space loss (`20 log(4πd/λ)`) + receive gain − losses; noise = `kTB·NF`. The margin over the required SNR becomes an outage probability under fading: Rayleigh `1 − e^{−1/M}`, Rice through the Marcum Q-function, cross-checked by a seeded Monte Carlo. *Ref:* Friis 1946; Rappaport ch. 4–5.

### Path profile & diffraction

The Earth bulges (`d₁d₂ / 2kR` with k = 4/3 for normal refraction). A hill inside the first Fresnel zone costs signal; the knife-edge loss `J(v)` from ITU-R P.526 depends on the clearance parameter `v`. Deygout finds the worst edge, then recurses on the two sub-paths; Bullington replaces all edges with one equivalent edge. They bracket the truth, so both are shown. *Ref:* ITU-R P.526; Deygout 1966.

### Two-ray ground reflection

Near the ground, the direct wave and the ground reflection interfere. The reflection coefficient comes from the complex permittivity of the soil (ITU-R P.527) and depends on polarisation; vertical polarisation has a Brewster-angle dip. Beyond the breakpoint `4h₁h₂/λ` the loss grows at 40 dB per decade instead of 20. *Ref:* ITU-R P.527; Rappaport §4.6.

### HF skywave ray tracer

Below about 30 MHz the ionosphere bends rays back to Earth. The refractive index is `n² = 1 − f_N²/f²`, where the plasma frequency `f_N` follows a Chapman or quasi-parabolic layer. Rays are integrated with RK4 in Earth-centred polar coordinates; Bouguer's law (`r·n·cos β` constant) is checked along every ray. Bisection finds the skip distance and the maximum usable frequency; the quasi-parabolic case is checked against the Croft–Hoogasian closed form. *Ref:* Davies, *Ionospheric Radio*; Croft & Hoogasian 1968.

### Bit error rate explorer

For each modulation the exact Gray-coded bit error rate in white noise and in Rayleigh fading, plus a seeded Monte Carlo of the real modulator, noise and detector with Wilson confidence intervals. Brent's method finds the Eb/N0 needed for a target error rate; the Shannon bound shows what any modem could do. *Ref:* Proakis & Salehi ch. 4; Cho & Yoon 2002.

### Bandpass sampling planner

An ADC can sample a band directly at far less than twice its top frequency, if the band folds into one Nyquist zone cleanly: valid rates are `2f_H/n ≤ f_s ≤ 2f_L/(n−1)`. The tool lists every valid range with guard bands, shows where the band lands (inverted in even zones), checks it by folding thousands of frequencies, and combines quantisation and clock-jitter SNR. *Ref:* Vaughan, Scott & White, IEEE TSP 1991.

## The backend and its API

The API is a small Node 22 service on Render's free plan (Singapore), built by esbuild from the same TypeScript as the site.

| Endpoint | What it does |
|---|---|
| `GET /healthz` | Liveness, version, uptime, running jobs |
| `GET /v1/openapi.json` | OpenAPI 3.1 document |
| `GET /v1/tools` | Every tool's fields with bounds |
| `POST /v1/tools/{id}/run` | Run any tool headless with the same validation as the site |
| `POST /v1/yagi/optimise` | Yagi search with up to 25 s of server time |
| `GET/POST /v1/leaderboard` | The pocket-beam challenge; the server scores every submission itself |

Each calculation runs in its own `worker_thread` with a memory cap and a timeout, so `/healthz` keeps answering during a long search and a runaway job is terminated. At most two jobs run at once; more get a 503. Bodies are capped at 16 KB and must be JSON; unknown fields are errors. Two token buckets per client (60 requests and 6 calculations a minute). CORS allows only `https://reihooneh.github.io`. Logs are JSON lines with a hashed client address.

**Storage trade-off.** The leaderboard is a JSON file in `/tmp`, written atomically. Render's free instances have an ephemeral disk, so the board survives a process restart but resets when the instance is recycled or redeployed, and is re-seeded with the textbook design. Free Postgres would be deleted after 30 days and paid storage is out of scope, so this is the honest choice for a demo board; it is stated on the challenge.

## Trade-offs

- **Browser first.** All sixteen tools run in a Web Worker on the visitor's device: instant, private, and still working when the free server is asleep. The server is for what a browser should not do: a 25-second search, a shared board that needs one trusted scorer, and headless use from scripts.
- **TypeScript for the numerics.** One language for the site, the worker and the API means the server's scores are computed by exactly the code the browser shows. The moment-method fill and LU use split `Float64Array`s, which keeps a 300-segment solve near a second.
- **Harrington's pulse basis, not NEC's.** It is simpler to derive, handles junctions naturally, and converges well for wire antennas; NEC's three-term sinusoidal basis is more accurate for very short segments but much more code.
- **Declarative charts over a charting library.** One 400-line SVG renderer covers every chart, keeps the bundle small, and lets the browser tests check every label stays inside its chart.
- **Lenient validation for shared links, strict for the API.** A broken link should still open the tool (with a note about what was ignored); an API caller should get a clear 400.

## Interview questions

1. **How do you know the moment-method solver is right?** Four independent checks: the half-wave dipole's gain (2.15 dBi) and its impedance approaching 73 + j42.5 Ω as the wire thins; a monopole over ground at half the dipole impedance and 3 dB more gain; the short-dipole radiation resistance `20π²(L/λ)²`; and energy conservation (power integrated over the far-field sphere equals `½Re(VI*)` to 0.1 %). The last one catches sign and factor errors that the others can miss.
2. **Why differential evolution for the Yagi rather than gradient descent?** The objective is cheap to evaluate but non-smooth (SWR penalties, a capped F/B) and multi-modal; DE needs no gradients, handles box constraints naturally, and with a seeded textbook start improves on the classic design within a few hundred solves.
3. **What happens if 1,000 people hit the API at once?** Per-client rate limits reject floods; at most two jobs run concurrently and the rest get a 503 with a clear message; each job is killed at its timeout. The site itself is static on GitHub Pages and keeps working, because every tool also runs in the browser.
4. **How do you stop someone faking a leaderboard score?** The client never sends a score. It sends geometry; the server validates it, runs the solver itself in a worker thread, applies the SWR rule, and only then places it.
5. **How does a shared link stay safe?** The inputs are base64url JSON in the hash, capped at 8 KB, parsed as data, then put through the same validator as the form: unknown keys and out-of-range values are dropped and reported. Nothing is ever inserted as HTML, and the CSP forbids inline scripts anyway.

## Three extension ideas

1. **Real ground for verticals:** Sommerfeld–Norton ground in the wire solver, so a vertical's low-angle loss over poor soil shows up.
2. **Pareto Yagi search on the server:** optimise gain against bandwidth and return the whole trade-off curve, not one design.
3. **Touchstone import:** read measured `.s2p` files into the receiver chain and the matching designer, so real parts replace ideal ones.
