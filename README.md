# AruTypes

A keyboard-first typing test with honest metrics, a ghost race against your own
personal best, drills built from the keys you actually miss, and keystroke
sounds you can choose from.

**Live: [arpittypes.vercel.app](https://arpittypes.vercel.app)**

New to it? The **how it works** button in the top bar explains ghost, drill,
sounds and the shortcuts, and the line under the words says what the active
ghost or drill is doing right now.

No framework, no bundler, no build step, no runtime dependencies. The browser
loads the files as-is.

## Features

**Testing**
- Time modes (15 / 30 / 60 / 120 / 180s) and word modes (10 / 25 / 50 / 100 / 200)
- Punctuation and numbers modifiers that produce readable prose, not random symbols
- Infinite word buffer: fast typists can never run the field dry
- Backspace walks back into the previous word only if that word still has a mistake
- Caps Lock warning, focus-loss overlay, smooth caret and line scrolling
- Three-row field sized from its own line height, so rows can never overlap;
  the queue is topped up mid-run and continues the same sentence
- Spacious type: large mono glyphs, wide word gaps, one row of breathing room
  above and below the active line

**Measurement**
- **Net WPM** — correct characters ÷ 5, per minute
- **Raw WPM** — every character you produced, right or wrong
- **Accuracy** — `correct / (correct + incorrect + extra + missed)`, so skipped
  characters count against you
- **Consistency** — `100 − coefficient of variation` of *instantaneous* per-second
  WPM, not of a running average, which is what makes the number mean something
- Character breakdown: correct, incorrect, extra, missed, and total keystrokes

**Type**
- Three voices, none of them downloaded: monospace for the words and every
  figure, a system sans for the interface, and a serif only for the score on
  the results screen (the terminal theme opts out and stays monospace)
- The result is set like a page: a large score, one sentence saying what the
  number means, then a band of figures divided by hairlines

**Mobile**
- The capture field is a fixed 1px box in the viewport, so opening the
  keyboard never scrolls the page away from the words
- One keystroke is one character: Android sends `keydown` *and* an `input`
  event for the same key, so the second arrival is dropped, and a whole
  autocorrected word is ignored rather than typed
- The stage is top-aligned on small screens, where a centred one clips the
  words off the top once the soft keyboard halves the viewport

**Sound**
- Five synthesised switch packs — Cherry MX Blue, Topre, Typewriter, Lubed
  linear, Membrane — picked in Settings, auditioned with a *listen* button
- Generated with the Web Audio API: no audio files, nothing downloaded, works
  offline, and every press is slightly different so it never sounds robotic
- Each press is four layers, which is what makes it read as a keyboard: a
  sub-5 ms noise transient (the tick), a ring at the switch's own pitch, a
  120-260 Hz thock from the plate, and the quieter, darker return stroke when
  the key comes back up ~50 ms later — then a short synthesised room over the top
- Space and enter get the heavier, lower version of the same switch; the
  typewriter adds its bell on enter and the carriage slide on space

**No stale builds**
- The service worker sends HTML and JS to the network first and only falls back
  to cache offline, so a deploy can never pair a new page with an old script
- Preview and localhost hosts do not register a worker at all (an old one is
  removed), and the dev server answers `Cache-Control: no-store`
- Every listener is bound through a guard that survives a missing element, so
  one absent node costs one feature instead of the whole interface

**The word field**
The field is two boxes, and that is the whole point. `.words-box` is a fixed,
invisible window: exactly three rows tall, `overflow: clip`, `flex: 0 0 auto` so
a short browser window cannot squeeze it. `#words` sits inside it and is the only
thing that ever gets a transform, so finished rows leave through the top of the
window and the next row arrives at the bottom.

Both jobs used to belong to one element — the transform was on the element that
also clipped. A clip moves with a transform, so nothing scrolled: the block of
three rows slid up over the timer and the options, the next line never arrived,
and the caret drifted into the empty band below. Keep the box that clips and the
box that moves separate, and measure the *window* (`clientHeight`) when working
out how many rows are visible, never the text inside it.

**Ghost race**
Every personal best stores its per-second curve. On the same settings, a dashed
line and a progress marker race your past self, with a live `+/-` character delta.

**Drills**
Per-key accuracy is tracked locally. The stats panel shows a keyboard heatmap of
your weakest keys and can generate a word list built from the words containing
them. A drill is a mode, not a one-way trip: the **drill** button lights up while
it is on, and clicking it again drops you back into the exact test it interrupted
(same mode, same length). Changing case, punctuation, numbers or mode also ends
the drill, and always through the same `clearDrill()` path, so the length row can
never be left showing time values for a 25-word test.

**Everything else**
- Six themes (five dark, one light), persisted
- Optional synthesised keystroke sounds (Web Audio, no files)
- Focus mode — dims the interface while you type
- Shareable result card: renders a 1200×630 PNG for download or the native share sheet
- Installable PWA with offline support via a service worker
- Responsive down to phone widths, keyboard operable, `prefers-reduced-motion` aware
- 100 runs of history, personal bests per exact configuration, streaks, WPM trend

## Structure

```
index.html            markup + all CSS (themes are CSS custom properties)
app.js                the engine: test lifecycle, input, results, dashboard
lib/core.js           pure logic — corpus, word generation, stats, ghost, drills
lib/storage.js        localStorage: history, settings, per-key stats
lib/chart.js          canvas charts fed by theme colours
lib/audio.js          synthesised keystroke sounds (four layered voices)
lib/picker.js         the dropdown we draw ourselves, since a native select
                      opens a white OS menu over the dark UI
lib/share.js          result-card renderer
sw.js                 offline cache
tests/                145 tests (logic, audio shape, the dropdown, and full jsdom runs)
scripts/make-assets.sh regenerates icons and the OG card
```

`lib/core.js` is deliberately DOM-free, which is why the maths can be unit-tested
without a browser.

## Local development

ES modules need to be served over HTTP (not `file://`):

```bash
npm run dev      # node scripts/serve.mjs .  -> http://localhost:3000 (no-store)
```

## Tests

```bash
npm ci
npm test         # 32 tests: metrics, corpus, generator, plus a jsdom smoke run
```

The smoke tests boot the real `index.html` in jsdom, type whole tests, and assert
on scores, persistence, results rendering and personal-best detection. They run in
CI on every push and pull request (`.github/workflows/ci.yml`).

## Assets

Icons and the social card are generated, not hand-drawn:

```bash
bash scripts/make-assets.sh    # needs ImageMagick + DejaVu fonts
```

## Privacy

Everything — runs, personal bests, per-key accuracy, settings — lives in
`localStorage` in your browser. Nothing is transmitted, and there is no account.
Clearing history and key data is available in the stats panel.

## Deploy

Hosted on Vercel as a static site: `vercel.json` sets the legacy
`/arpittypes.html` → `/` redirect, cache policy (JS and the service worker always
revalidate; icons are immutable) and baseline security headers.

The service worker shell is versioned: bump `VERSION` in `sw.js` when you change
`index.html`, the manifest or the icons, otherwise returning visitors keep the
cached shell. JS is intentionally *not* precached, so code changes land on the
next visit without a version bump.

Auto-deploy on push is not enabled: the Vercel GitHub app is not installed for
this repository, so deployments are triggered through the Vercel project. Install
the app on `arpitsinghgit/arpittypes` from the project's Git settings to finish
that wiring.
