# arpittypes

A single-page, offline-capable typing test — **Types // Advanced Portfolio App**.

![static](https://img.shields.io/badge/hosting-Vercel-black?logo=vercel)

## What it is

`index.html` is a fully self-contained typing trainer. No build step, no dependencies,
no bundler — open the file and it runs. The only network request is the
JetBrains Mono webfont from Google Fonts.

## Features

- **Modes** — timed (15s / 30s / 60s / 120s) and word-count based
- **Modifiers** — punctuation `[@]` and numbers `[#]` toggles
- **Live HUD** — real-time WPM and accuracy while typing
- **Results panel** — WPM, raw WPM, accuracy, consistency, error breakdown, and a
  canvas WPM-over-time graph
- **Themes** — neon synthwave (default), hacker, sunset, dracula
- **Personal bests** persisted in `localStorage`, with a new-record badge
- **Caps Lock warning** and focus-loss overlay

Everything is client-side: keystrokes and scores never leave the browser.

## Run locally

```bash
python3 -m http.server 3000
# then open http://localhost:3000
```

Or simply open `index.html` in a browser.

## Deploy

Live at **[arpittypes.vercel.app](https://arpittypes.vercel.app)**.

Vercel project: `arpittypes` (team `arpitnetra`), deployed straight from this
repo on `main` — there is no build step. `vercel.json` adds a permanent redirect
from the legacy `/arpittypes.html` path to `/` and baseline security headers.

Auto-deploy on push is **not** wired up yet: the Vercel GitHub app is not
installed for this repo, so Vercel can't receive push events. To enable it,
install the app on `arpitsinghgit/arpittypes` from the project's Git settings in
the Vercel dashboard — from then on every push to `main` ships to production.

Preview deployments are protected by Vercel Authentication, so only the
production domain is publicly reachable.
