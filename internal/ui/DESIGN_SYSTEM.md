# QWENTIZE UI — Design System (FROZEN CONTRACT)

> Read this fully before writing a single line. Every subagent builds against
> this contract. **Do not redefine tokens, do not invent new colors, do not edit
> files you do not own.** Import the shared primitives. Match the surrounding code.

This is the web UI that **replaces the default llama.cpp / Qwen web chat UI**. It
is a vanilla, **no-build** ES-module web app embedded into the `qwentize` Go
binary via `go:embed` and served by `qwentize ui`, which reverse-proxies the
model endpoint (OpenAI-compatible `/v1/*`, native `/completion`, `/metrics`,
`/slots`, `/props`, `/health`). No bundler, no npm, no runtime CDN — it must work
fully offline, like the rest of qwentize.

---

## 0. The idea — "Aurum"

The theme is **wealth as compute, and compute as freedom**. Tokens are currency.
Models are assets. A faster decoder is a higher yield. The interface should feel
like the private terminal of someone who owns appreciating intelligence — molten
gold over obsidian, calm, precise, expensive, *earned*. Never gaudy, never a
casino. Restraint is the luxury. Negative space is wealth.

Motif carried from the CLI: **"fire ahead, verify behind"** — the speculative
quiver-arrow (`»»———→`). Gold ascends; structure is cool; growth is jade.

"Visuals only today's top models can produce" means **generative, GPU/Canvas art
authored in code**: a liquid-gold ambient shader, an abundance particle field,
data-art that breathes. Not stock images — there are none to embed.

---

## 1. Color tokens (CSS custom properties — defined in `css/tokens.css`)

Bridges the existing CLI palette (cyan structure, gold accent, green success).

```
/* Obsidian base */
--bg-void:    #07080B;   /* deepest */
--bg-abyss:   #0A0B10;   /* app background */
--bg-surface: #111319;   /* panels */
--bg-raised:  #171A22;   /* cards, popovers */
--bg-inset:   #0D0E13;   /* wells, inputs */
--hairline:   #23262F;   /* 1px borders */

/* Aurum — molten gold (primary wealth) */
--gold-bright: #F6DF9A;
--gold:        #D9B45A;   /* the brand gold */
--gold-deep:   #A6802F;
--gold-ember:  #6E531A;
--grad-aurum:  linear-gradient(135deg,#F6DF9A 0%,#D9B45A 45%,#A6802F 100%);

/* Platinum / ink (text) */
--ink-bright: #F5F3EC;    /* headings on dark */
--ink:        #D8D5CC;    /* body */
--ink-muted:  #9A958B;    /* secondary */
--ink-faint:  #635F58;    /* hints, disabled */

/* Cyan — structure / links / MTP (from CLI primary) */
--cyan:       #41E0D0;
--cyan-deep:  #1F9FB0;

/* Jade — growth / profit / accepted tokens (from CLI success) */
--jade:       #4ADE80;
--jade-deep:  #1FA463;

/* Crimson — loss / error / rejected */
--loss:       #FF5C5C;
--loss-deep:  #B23030;

/* Glass + glow */
--glass:      rgba(17,19,25,0.66);
--glow-gold:  0 0 24px rgba(217,180,90,0.28);
--glow-jade:  0 0 20px rgba(74,222,128,0.22);
```

Semantic usage — **never hardcode hex; use the var**:
- Wealth / brand / primary action / value-up → gold.
- Structure, links, navigation, MTP/draft concepts → cyan.
- Profit, acceptance, success, "in the green" → jade.
- Loss, error, rejection, "in the red" → crimson.
- Money/number readouts → `font-variant-numeric: tabular-nums`.

## 2. Typography (`tokens.css`) — system stacks only (offline)

```
--font-display: "Iowan Old Style","Palatino Linotype",Palatino,Georgia,"Times New Roman",serif; /* wealth headings, high-contrast serif */
--font-ui:      system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;            /* all UI */
--font-mono:    ui-monospace,"SF Mono","JetBrains Mono","Cascadia Code",Menlo,Consolas,monospace; /* code, token streams, figures */
```

Type scale (rem): `--t-xs .75 / --t-sm .875 / --t-base 1 / --t-lg 1.125 /
--t-xl 1.375 / --t-2xl 1.75 / --t-3xl 2.5 / --t-display 3.75`.
Display headings use `--font-display`, letter-spacing `-0.02em`. Body line-height
1.6. Numbers tabular.

## 3. Space / radius / motion

```
--sp-1 4px  --sp-2 8px  --sp-3 12px  --sp-4 16px  --sp-5 24px  --sp-6 32px  --sp-8 48px  --sp-10 64px
--r-sm 6px  --r-md 10px  --r-lg 16px  --r-xl 24px  --r-pill 999px
--ease-out: cubic-bezier(.22,.61,.36,1);
--ease-spring: cubic-bezier(.34,1.56,.64,1);
--dur-fast 140ms  --dur 240ms  --dur-slow 480ms
--z-base 0  --z-dock 50  --z-overlay 100  --z-palette 200  --z-toast 300
```

**Every animation must be wrapped in `@media (prefers-reduced-motion: no-preference)`**
or gated by the `motion` library's `prefersMotion()`. The app must be fully usable
and beautiful with motion off.

## 4. Layout — the app shell (owned by agent 10)

```
┌──────────────────────────────────────────────────────────────────┐
│  TOPBAR  crest · view title · endpoint switcher · model · tok/s · ⌘K │ 56px
├──────┬──────────────────────────────────────────────┬─────────────┤
│ RAIL │                                              │  TICKER DOCK │
│ 64px │              VIEW CANVAS  (#view-root)        │  320px       │
│ icons│         (active view mounts here)             │ token-economy│
│ +    │                                              │ HUD + health │
│crest │                                              │ (agent 13)   │
└──────┴──────────────────────────────────────────────┴─────────────┘
```

- Grid: `grid-template-columns: 64px 1fr 320px;` rows `56px 1fr`.
- Responsive: ≤1100px the ticker dock collapses to a drawer; ≤720px the rail
  collapses to a bottom bar; canvas is full-width. (agent 24 owns responsive.)
- Ambient WebGL background (agent 1) sits behind everything at `--z-base`,
  `position:fixed; inset:0; pointer-events:none`.

## 5. Views & the router (CONTRACT — do not change signatures)

Each view is an ES module at `js/views/<id>.js` with a **default export**:

```js
export default {
  id: 'chat',                 // unique, matches registry + route hash
  title: 'Atrium',            // human title shown in topbar
  icon: 'chat',               // icon id from assets/icons.svg sprite
  nav: true,                  // show in left rail? (false = reachable via palette only)
  order: 0,                   // rail sort order
  async mount(root, ctx) {    // root: empty HTMLElement; ctx: see §6. Return cleanup fn or undefined.
    // build DOM into root. Subscribe via ctx.store. Return () => {...} to tear down.
  },
};
```

Registered view ids (file path → id → owning agent):
| id | file | title | agent |
|----|------|-------|-------|
| chat     | views/chat.js     | Atrium    | 6  |
| treasury | views/treasury.js | Treasury  | 12 |
| economy  | views/economy.js  | Mint      | 13 |
| ledger   | views/ledger.js   | Ledger    | 14 |
| spec     | views/spec.js     | Quiver    | 15 |
| metrics  | views/metrics.js  | Engine    | 16 |
| forge    | views/forge.js    | Forge     | 17 |
| train    | views/train.js    | Studio    | 18 |
| envision | views/envision.js | Vision    | 19 |
| pipeline | views/pipeline.js | Pipeline  | 20 |

`router.js` (provided, working) reads `location.hash` (`#/chat`), looks up the
view in `registry.js`, mounts it into `#view-root`, calls the previous view's
cleanup. Default route `#/chat`. **Do not edit router.js or registry.js** — they
already lazy-import every path above.

## 6. The mount context `ctx` (provided by main.js — frozen)

```js
ctx = {
  store,        // see §7 — reactive app store
  api,          // see §8 — endpoint client
  el(tag, props, ...children),   // tiny hyperscript helper (js/core/dom.js)
  icon(id, props),               // -> <svg> using the sprite
  toast(msg, kind),              // kind: 'info'|'gold'|'jade'|'loss'
  fmt,          // formatters: fmt.usd(n), fmt.num(n), fmt.tokens(n), fmt.pct(n), fmt.bytes(n), fmt.duration(ms)
  motion,       // js/core/motion.js (agent 5): motion.prefersMotion(), motion.spring(...), motion.shimmer(el)
  viz,          // js/viz/index.js (agent 4): viz.gauge(...), viz.sparkline(...), viz.stream(...), viz.flow(...)
};
```

`el`, `icon`, `fmt`, `toast` are provided by the foundation (`js/core/dom.js`,
`js/core/format.js`). `motion` and `viz` are authored by agents 5 and 4 but
their **public method names above are frozen** — agents implement exactly those.

## 7. Store (`js/core/store.js`) — provided, agent 23 hardens (interface FROZEN)

```js
store.get(key)                 // read state
store.set(key, value)          // write + notify
store.update(key, fn)          // functional update
store.subscribe(key, fn)       // -> unsubscribe(); fn(value) called on change + once now
store.subscribeAll(fn)         // any change
```
Canonical keys (agents read these; only owners write):
`endpoint` {name,base}, `endpoints` {...}, `model`, `health` {status,model},
`conversations` [...], `activeConversationId`, `messages` (active convo msgs),
`session` {tokensIn,tokensOut,costUsd,savedUsd,tokPerSec}, `metrics` (last /metrics
scrape), `slots`, `treasury` (model assets), `runs` (training-run ledger),
`pricing` {inUsdPerMTok,outUsdPerMTok,gpuUsdPerHr}, `theme` 'aurum'|'platinum',
`prefs`. State persists to `localStorage` under `qwentize.ui.*` (agent 23).

## 8. API client (`js/core/api.js`) — provided working, agent 23 hardens (FROZEN signatures)

All calls hit **same-origin** paths (the Go proxy forwards them; never call the
model host directly — CORS-free by design):

```js
api.chatStream({messages, model, temperature, max_tokens, signal}, onDelta)  // -> Promise<{text, usage}>; onDelta(textChunk)
api.chat(opts)                 // non-streaming -> {text, usage}
api.complete({prompt, n_predict, temperature, signal}, onDelta)   // native /completion, resolves {text, tokPerSec}
api.models()                   // -> [{id}]
api.health()                   // -> {status, model}
api.props()                    // -> raw /props
api.metrics()                  // -> parsed Prometheus map {key:number}
api.slots()                    // -> [...]
```
SSE parsing, `AbortController` support, and error normalization are in the
provided impl. Errors throw `ApiError{status,message}`; views catch and `toast`.

## 9. Component & CSS conventions

- **CSS files**: one per module, in `css/`, already `@import`ed by `css/main.css`
  (do not edit main.css). Scope every selector under a root class to avoid
  collisions: e.g. chat styles live under `.v-chat`, treasury under `.v-treasury`,
  composer under `.c-composer`. View root elements get class `v-<id>`.
- **No global element selectors** in module CSS (no bare `div{}`, `button{}`).
  Base resets live in `base.css` (foundation). Style your own classes.
- **Class naming**: views `.v-<id>`, components `.c-<name>`, visuals `.fx-<name>`.
- **DOM**: build with `ctx.el(...)`; no `innerHTML` with untrusted/model text —
  use `textContent`. Markdown rendering goes through agent 7's renderer, which
  sanitizes. Code is dependency-free.
- **Icons**: reference `assets/icons.svg` sprite via `ctx.icon('name')`. Agent 3
  owns the sprite + the canonical icon id list (publish it in a comment header).
- **Accessibility**: keyboard-reachable, visible `:focus-visible` gold ring,
  ARIA roles on interactive widgets, `aria-live="polite"` for streaming + toasts.
  (agent 24 audits, but build accessible from the start.)

## 10. Data when there is no backend (aspirational panels)

Treasury, Ledger, Forge, Studio, Vision, and parts of Economy/Spec may have no
live data. Provide **elegant, believable seed data** in the module (clearly a
`SEED`/`DEMO` const), shaped so it can later be swapped for a real `api`/`store`
feed. Never block the UI waiting on a backend; degrade gracefully when `/metrics`
or `/slots` 404 (older servers). Show a tasteful "demo data" chip where values are
synthetic so we are honest about it.

## 11. Quality bar (enforced at integration)

- `go build ./...` passes; `qwentize ui` serves the app; `/` returns 200.
- Every JS file passes `node --check`.
- Zero uncaught console errors on load and on visiting every view.
- No external network requests at runtime (offline-clean). No CDN, no fonts fetch.
- Full keyboard nav; reduced-motion honored; mobile (≤720px) usable.
- It must look like one designed product, not 25 stitched parts. When unsure,
  choose restraint and align to existing views.
