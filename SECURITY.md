# Security

Lobeworks is a static site plus a small JSON API. It holds no accounts, no personal data and no secrets. This is how it defends what it does have: visitors' browsers, the API's CPU, and the integrity of the leaderboard.

## Threat model

| Area | Threat | Mitigation |
|---|---|---|
| Frontend | Script injection through tool output, API replies or shared links | All text inserted with `textContent`; the DOM helper refuses `style` and never uses `innerHTML`. Strict CSP: `default-src 'none'`, `script-src 'self'`, no `unsafe-inline` or `unsafe-eval`, no inline scripts or style attributes (checked by the browser tests). |
| Frontend | Malicious or oversized shared URL | Token capped at 8 KB and restricted to base64url characters, parsed as JSON data, then validated against the field declarations; unknown keys and out-of-range values are dropped and reported, not used. |
| Frontend | Data leaking to third parties | `connect-src` allows only the site and its API; fonts and three.js are self-hosted; no analytics or trackers; `referrer` is `no-referrer`. The browser tests fail on any request to another host. |
| Frontend | Freezing the page with heavy inputs | Every field has tight bounds; calculations run in a Web Worker; each tool is tested at its largest allowed inputs; the wire solver caps models at 300 segments. |
| Frontend | CSV formula injection in exports | Cells beginning with `=`, `+`, `-`, `@` (and not a number) are prefixed with `'`. |
| Backend | Malformed or hostile JSON | `Content-Type` must be JSON; body capped at 16 KB (declared and streamed); bodies must be plain objects; strict validation against the same declarations as the site; unknown fields, including `__proto__`, are rejected. |
| Backend | CPU exhaustion | Two per-client token buckets (60 requests and 6 calculations a minute); at most two concurrent jobs (503 beyond); every job in its own worker thread with a 256 MB heap cap and a timeout after which it is terminated; Yagi search budget capped at 25 s. |
| Backend | Slow-loris and hung connections | `headersTimeout` 20 s, `requestTimeout` 60 s, `keepAliveTimeout` 5 s, at most 100 requests per socket. |
| Backend | Cross-origin abuse from other sites | CORS allows only `https://reihooneh.github.io`; no cookies or credentials are used. |
| Backend | Faked leaderboard scores | Clients send geometry only; the server validates it, scores it with its own solver, enforces the SWR rule and a 10 s per-client cooldown; names are limited to `[A-Za-z0-9 _.-]{2,24}`. |
| Backend | Information leaks in errors and logs | Errors are short fixed messages (validation details are truncated); stack traces never leave the server; logs are JSON lines with a SHA-256-hashed client address. Responses carry `nosniff`, `no-store`, `Referrer-Policy: no-referrer` and `default-src 'none'`. |
| Supply chain | Compromised dependencies | No runtime dependencies on the server beyond Node itself (the bundle is built from first-party code); pinned dev dependencies with a lockfile; CI uses `npm ci`. |

The leaderboard lives on Render's ephemeral disk; losing it is an availability issue, not a security one, and it re-seeds itself.

## Security review before release

I tried, and the tests now cover: oversized bodies (413), wrong content types (415), invalid JSON, arrays instead of objects, prototype-pollution keys, path traversal in tool ids, out-of-range and non-numeric values, a 60 s optimiser budget, markup in leaderboard names, a submission claiming its own gain, request floods (429), a hostile shared link with markup and `1e308`, and an over-long shared link. Every tool was also run at the minimum and maximum of every field to confirm it finishes quickly or fails with a plain message.

## Reporting a problem

Please open a private security advisory on this repository (Security → Advisories → Report a vulnerability), or email reihaneh26686@gmail.com with "Lobeworks security" in the subject. I aim to reply within a week. Please don't test against the live API with load: it is a free instance.
