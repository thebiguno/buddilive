# View Design

Computer-specific display options for Buddi Live: **Theme** (Light/Dark) and **Size**
(UI scale multiplier). These settings live **only in browser localStorage** — they are
never saved to the database.

Status legend: `[x]` done · `[~]` in progress · `[ ]` not started

---

## Decisions

- **Menu name: "View"**, placed in the main toolbar immediately to the **left of System**
  (standard desktop convention: display-only options live under View).
- **Flat menu, not submenus.** One dropdown with `THEME` and `SIZE` section headers and a
  check mark (✓) on the active choice. `ToolbarMenu` already supports `header` items;
  `checked` support was added.
- **Theme values:** `light` (default), `dark`. Implemented via `data-theme="dark"` on
  `<html>`; light is the absence of the attribute. A "System/Auto" option may be added later.
- **Size values** (root font-size on `<html>`; base is 13px today):

  | Value     | Label        | Root font size |
  |-----------|--------------|----------------|
  | `x-small` | Extra Small  | 11px           |
  | `small`   | Small        | 12px           |
  | `normal`  | Normal       | 13px (default) |
  | `large`   | Large        | 15px           |
  | `x-large` | Extra Large  | 17px           |

  Almost the whole UI is Tailwind (`rem`-based font/spacing), so scaling the root font
  size scales nearly everything. Hardcoded `px` values that do **not** scale automatically
  (e.g. AG Grid CSS variables in `index.css`) were converted to `rem`.
- **localStorage keys:** `buddilive.theme`, `buddilive.size`. Values are validated on
  read; unknown/missing values fall back to the defaults.
- **Accounts sidebar width** is persisted the same way (`buddilive.accountsSidebarWidth`),
  clamped to a sane 150–600px range on **both save and load** (garbage or out-of-range
  stored values fall back to the default / bounds). Saved once at the end of a drag.
- **No flash on load:** a small inline script in `WebContent/index.html` (logged-in
  branch only) applies the stored settings before first paint. `main.jsx` also calls
  `applyViewSettings()` before rendering as a backstop (and for the Vite dev server,
  which uses `react-ui/index.html` with the same inline script).
  ⚠️ The size map is duplicated in the inline scripts — keep it in sync with
  `src/lib/viewSettings.js`.
- **Login page is not themed.** The logged-out page is a separate server-rendered page
  (`WebContent/index.html` `<#else>` branch, `css/login.css`) that never loads the React
  bundle, so it is unaffected. Settings apply immediately upon login because the inline
  script runs in the logged-in branch's `<head>`.
- **Dark theme is a two-pass effort:**
  - *Pass 1:* plumbing only — `data-theme="dark"` gave a **medium grey background**
    (`#757575`) so dark vs. light was obviously distinguishable while testing.
  - *Pass 2 (implemented):* full dark theming via an **unlayered `[data-theme="dark"]`
    remap layer** in `src/index.css` (beats the Tailwind cascade layers, so no `dark:`
    variants and no JSX churn): background/panel/border/text utilities, arbitrary hex
    backgrounds, gradients (via `--tw-gradient-from`/`--tw-gradient-to`), overlays
    (`bg-white/60`…`/90`), scrollbars, AG Grid alpine variables, and recharts chrome
    (grid/ticks/legend/tooltip — categorical series colors intentionally unchanged).
    Light mode is untouched (all rules are scoped to `[data-theme="dark"]`).
- **Translation keys** added to `WebContent/WEB-INF/classes/i18n.properties`
  (VIEW, THEME, THEME_LIGHT, THEME_DARK, SIZE, SIZE_EXTRA_SMALL … SIZE_EXTRA_LARGE);
  other locales fall back to these until translated.

## Files

| File | Role |
|------|------|
| `WebContent/react-ui/src/lib/viewSettings.js` | Settings module: get/set/persist/apply theme, size, sidebar width |
| `WebContent/react-ui/src/test/viewSettings.test.js` | Unit tests for the module |
| `WebContent/react-ui/src/components/ui/Toolbar.jsx` | `ToolbarMenu` `checked` (check mark) support |
| `WebContent/react-ui/src/App.jsx` | View menu (flat, section headers, radio-style checks) left of System |
| `WebContent/react-ui/src/index.css` | Root font-size split, `dark` custom variant, interim dark grey, AG Grid rem conversion |
| `WebContent/react-ui/src/main.jsx` | `applyViewSettings()` before render |
| `WebContent/react-ui/index.html` | Pre-paint bootstrap script (dev) |
| `WebContent/index.html` | Pre-paint bootstrap script (deployed, logged-in branch only) |
| `WebContent/WEB-INF/classes/i18n.properties` | New translation keys |
| `scripts/screenshot/` | Dev-only screenshot harness (puppeteer-core + system Chrome) + demo-data seeder; workflow documented in `AGENTS.md` |

## Checklist

- [x] Design agreed (name, flat menu, localStorage, size multipliers)
- [x] `viewSettings` module + unit tests
- [x] View menu in toolbar (left of System), check marks on active theme/size
- [x] Size scaling via root font-size; AG Grid px → rem
- [x] Pre-paint bootstrap (deployed + dev), no login-page theming
- [x] Dark pass 1: medium grey background as a visible placeholder
- [x] Translation keys
- [x] Accounts sidebar width persisted in localStorage (clamped 150–600px on save and load)
- [x] Dark pass 2: full dark theme via the `[data-theme="dark"]` remap layer (utilities, gradients, overlays, scrollbars, AG Grid, recharts chrome)
- [x] Live screenshot verification (dark + light, normal + extra large; accounts, transactions, budget, preferences, View menu, all four report types with seeded data)
- [ ] **Mobile view:** View menu / settings for `MobileApp.jsx` (deferred; revisit at test time)

## Feature complete?

**Almost — pass 1 and dark pass 2 are implemented and screenshot-verified; only the deferred mobile view remains.**