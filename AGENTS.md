# Running the program (BuddiLiveStandalone)

This is the command-line equivalent of the Eclipse launch of `BuddiLiveStandalone`
(Project → Clean, then launch). The app listens on
`http://localhost:8686/buddilive/` by default.

## Prerequisites

- JDK 21+ (Homebrew `openjdk`):

  ```sh
  export JAVA_HOME="$(brew --prefix openjdk)/libexec/openjdk.jdk/Contents/Home"
  export PATH="$JAVA_HOME/bin:$PATH"
  ```

- A running PostgreSQL instance on `localhost:5432` (see check below).
- The Moss Restlet library JAR (`WebContent/WEB-INF/lib/moss-restlet-*.jar`), produced from the sibling `ca.digitalcave.moss.restlet` checkout (`ant jar` there).

## Check PostgreSQL is running (do this BEFORE every launch)

```sh
# Either:
pg_isready -h localhost -p 5432
# Postgres.app installs it here if it is not on PATH:
/Applications/Postgres.app/Contents/Versions/18/bin/pg_isready -h localhost -p 5432
# Fallback (works without Postgres tools installed):
nc -z localhost 5432
```

If PostgreSQL is not accepting connections, start it (e.g. Postgres.app, or
`brew services start postgresql`) and re-check. Do not start the app against a
stopped database.

## Compile

`build/classes` is what Eclipse uses; recompile after any source change:

```sh
mkdir -p build/classes
find src -name '*.java' | sort | xargs javac --release 21 -encoding UTF-8 \
  -cp "lib/*:WebContent/WEB-INF/lib/*" \
  -d build/classes

# MyBatis mappers are resources; javac does not copy them.  Without this step a
# stale copy under build/classes shadows the file you just edited (build/classes
# precedes src on the run classpath), and the app silently runs the old SQL.
find src -name '*.xml' | while read -r f; do
  rel="${f#src/}"; mkdir -p "build/classes/$(dirname "$rel")"; cp "$f" "build/classes/$rel"
done
```

## Run

```sh
java -cp "build/classes:src:WebContent/WEB-INF/classes:lib/*:WebContent/WEB-INF/lib/*" \
  ca.digitalcave.buddi.live.BuddiLiveStandalone
```

The classpath mirrors the Eclipse launch: this project's compiled output
(`build/classes`), the bundled Moss Restlet JAR (`WebContent/WEB-INF/lib`),
`WebContent/WEB-INF/classes` (translation resources), the `/lib` jars (Jetty,
Jakarta servlet API — local Eclipse-only libraries, not packaged in the
Tomcat WARs) and the web app's own `WebContent/WEB-INF/lib`. The `src` entry is
required so the MyBatis mapper XML files under `src/ca/digitalcave/buddi/live/db/`
are on the classpath.

To run in the background (logs to `/tmp/buddilive.log`):

```sh
nohup java -cp "build/classes:src:WebContent/WEB-INF/classes:lib/*:WebContent/WEB-INF/lib/*" \
  ca.digitalcave.buddi.live.BuddiLiveStandalone > /tmp/buddilive.log 2>&1 &
```

Override the port/web root with `-Dbuddilive.port=<port>` and
`-Dbuddilive.webRoot=<path>` (the standalone launcher reads these system
properties). Confirm readiness by fetching `http://localhost:8686/buddilive/`
(expect HTTP 200 and `<title>Buddi Live</title>` in the body).

The app reads its database config from
`WebContent/WEB-INF/classes/config.properties` (gitignored; local PostgreSQL
config for the dev server). Do not commit changes to it.
## Stop the server (do this by default every time)

Stop the background server at the end of the task — do not leave it running:

```sh
pkill -f ca.digitalcave.buddi.live.BuddiLiveStandalone
```

Or, if you have the PID from the background launch, `kill <pid>`. Verify it is gone with:

```sh
ps aux | grep BuddiLiveStandalone | grep -v grep
```
(expect no output).

## Test account (reusable)

Use the shared test account for all testing instead of real accounts:

- Email: `buddilive-ai-test@digitalcave.ca`. The password is stored in `AGENTS-SECRETS.md` (gitignored — never commit it).
- Reuse this account across testing sessions. Delete it and re-create it (via the register → activate → login flow) if the credentials leak, the data gets out of hand, or it needs a fresh reset.
- Additional throwaway accounts may be created for specific scenarios (e.g. a fresh user for a bug repro), but they must be deleted after the test — remove the row from `users`; the foreign keys cascade to `sources`, `entries`, `splits`, `transactions`, `scheduledtransactions`, `scheduledsplits`, `user_activations`, and `user_totp_backups`.
- 2FA is not enabled on this account. If it is ever enabled, store the 2FA secret in `AGENTS-SECRETS.md` (not in git) and update that file.

## UI verification via screenshots (live server)

For any React UI change (theming, layout, new views), verify visually against the running app — not just the unit tests. The harness lives in `scripts/screenshot/` (uses the system Chrome via puppeteer-core; run `npm install` there once — no browser download).

Workflow:

1. Start the server (see Run above; PostgreSQL check first). Rebuild the UI after any React source change — the server serves the built bundle from `WebContent/buddilive-react/`:

   ```sh
   npm --prefix WebContent/react-ui run build
   ```

2. Capture a screenshot (logs in with the shared test account automatically, handles the cookie-consent dialog, and a persistent Chrome profile in `/tmp/buddi-chrome-profile` keeps the session across runs):

   ```sh
   export BUDDI_TEST_PASSWORD=$(grep -A1 "Password" AGENTS-SECRETS.md | grep -o '`[^`]*`' | tr -d '`' | head -1)
   cd scripts/screenshot
   node shot.mjs /tmp/buddi-shot.png dark            # theme: light|dark, size: x-small..x-large
   node shot.mjs /tmp/buddi-shot.png dark normal --steps='[{"click":"Reports","wait":500},{"click":"Budget vs Actual"},{"click":"OK","wait":2000}]'
   node shot.mjs /tmp/buddi-shot.png dark --fresh    # drop cookies first so server-side flags (e.g. premium) are re-read
   ```

   `--steps` is applied after the theme reload (the full list with all options is documented at the top of `shot.mjs`): `{"click":text}` (clicks the deepest visible element whose trimmed text starts with `text` — tabs and menu items are plain divs, not buttons), `{"clickTitle":title}` (for icon-only buttons such as the help circles, which have no text), `{"sleep":ms}`, `{"key":"Escape"}`, `{"clickSel":"css","nth":n,"at":"center"|"sample"|{"fx":f,"fy":f},"button":"right","double":true}` (real mouse click inside a CSS-matched element; `"sample"` finds a point inside irregular shapes like pie sectors), `{"clickAt":[x,y]}` (raw viewport coordinates), `{"doubleClick":text}`, `{"rightClick":text}`, `{"hover":text}` / `{"hoverSel":"css"}` (mouse over an element), `{"type":"text","sel":"css","clear":true}` (type into an input, optionally focusing/clearing it first), `{"drag":{"from":END,"to":END}}` (real mouse drag; each END is `{"x":..,"y":..}` or `{"sel":"css","at":...}`), and `{"eval":"js"}` (evaluate in the page, prints the result). On login failure it saves `/tmp/buddi-login-fail.png` for debugging. **Read the PNGs back** to verify — do not assume a screenshot is correct from the exit code.

3. Seed demo data if the account is empty (charts/reports render nothing without data) — `node seed-demo-data.mjs` creates checking/savings/credit-card accounts, categories, a few months of transactions, and December budgets via the data API. Run it once per fresh account — re-running creates duplicate accounts/categories/transactions.

4. Premium features (all reports) are granted directly in the DB — `users.premium` is `char(1)` `'Y'`/`'N'` and usernames are stored as `SHA-256:1::…` hashes, so find the row by id, not email:

   ```sh
   /Applications/Postgres.app/Contents/Versions/18/bin/psql -h localhost -U buddilive -d buddilive \
     -c "SELECT id, email, premium FROM users;" -c "UPDATE users SET premium='Y' WHERE id=<id>;"
   ```

Gotchas learned the hard way:

- The built CSS/JS have fixed URLs (`assets/index.css`), so Chrome's HTTP cache will serve a stale bundle after a rebuild. `shot.mjs` calls `page.setCacheEnabled(false)` — keep it; `Network.setCacheDisabled` via CDP does **not** work here.
- Theme/size are applied by setting `localStorage` `buddilive.theme` / `buddilive.size` then reloading, so the pre-paint bootstrap runs with them.
- The login page is server-rendered (never loads React); the User ID input has **no `type` attribute**, so select inputs by DOM type (`i.type === 'text'`), never by CSS attribute selector, and submit with Enter.
- Report menu item labels come from `i18n*.properties` overrides and may differ from the `t()` fallbacks in the code — check the rendered menu before scripting `--steps` clicks.
- A flex row's control column needs `min-w-0`. Without it the column's `min-width: auto` floor is its *content* size, so a wide control pushes the row out of the dialog instead of shrinking — and a `<select>` sizes itself to its **widest option**, not its selected value, so one long option (the locale list has 875) can blow out a whole dialog. Pair it with `max-w-full` on the control.
- Stop the server when done (see above).

## Testing (backend + frontend)

`npm test` runs the whole suite (gate-script unit tests first, then the supply-chain gates — dependency audit, install-script policy, release-age quarantine, plus a non-fatal deprecation report — then the backend and frontend tests; every suite always runs, so a failure in one cannot mask the others — see `scripts/run-tests.mjs`). `npm run test:backend`, `npm run test:scripts`, and `npm run test:frontend` run the pieces separately. Requires Node >= 22.12 (vitest 5) and npm >= 11.21 (pinned via `engines` in every package.json; the install-script gate and `.npmrc` supply-chain settings need it).

**Supply-chain protection** (also runnable individually: `npm run audit`, `npm run check:install-scripts`, `npm run check:release-age`, `npm run check:deprecations`):

- `npm run audit` fails the suite when either JS package (`WebContent/react-ui`, `scripts/screenshot`) has a known moderate-or-worse advisory in its dependency tree (prod and dev). Run `npm audit` inside the package to see details. Needs network access (it queries the npm advisory endpoint), so offline machines will fail this suite.
- `npm run check:install-scripts` fails when a dependency has install scripts not yet covered by an `allowScripts` entry in the package's `package.json` (npm blocks unapproved lifecycle scripts by default; this gate needs npm >= 11.21). It fails closed — a missing install or unexpected npm output also fails the gate. When it fails, run `npm install-scripts ls` in that package, review the scripts, then `npm install-scripts approve <pkg>` (pinned to the reviewed version by default) or `npm install-scripts deny <pkg>`.
- Both JS packages carry an `.npmrc` with `min-release-age=7`: when npm *resolves* versions (i.e. `npm install` / `npm update` against a range), it refuses versions published in the last 7 days, so a compromised release has time to be detected before it can be installed. Note this gates resolution only — `npm ci` installs the committed `package-lock.json` as-is, so a bad version already in a lockfile is not caught here (the `check:release-age` gate below is the backstop for that, and `npm run audit` catches known advisories). For an urgent fix to a specific package, add it to `min-release-age-exclude[]=` in that `.npmrc` (and remove it afterwards). The same files set `strict-allow-scripts=true` (npm itself fails an install when a lifecycle script is not covered by `allowScripts`, not just the gate) and `dangerously-allow-all-scripts=false`. Requires npm >= 11.10.
- `npm run check:release-age` (`scripts/check-release-age.mjs`) enforces the 7-day quarantine against the *committed lockfiles*: every package version locked in either `package-lock.json` must have been published at least 7 days ago, or the gate fails. This is what catches a too-new version that slipped into a lockfile (the `min-release-age` setting does not apply to `npm ci` / committed lockfiles). It queries the npm registry for publish times (cached in `build/npm-registry-cache.json`, gitignored, shared with the deprecation report) and fails closed — a missing lockfile, unreachable registry, or unknown version fails the gate. The window can be raised for testing via `RELEASE_AGE_MIN_DAYS=<days>` but never lowered below 7.
- `npm run check:deprecations` (`scripts/check-deprecations.mjs`) reports dependencies the registry marks as deprecated, with the maintainer's reason, marking direct dependencies (any dependency type in the project's `package.json`, including `peerDependencies`). It is a report, not a gate: it never fails the build (deprecation usually means unmaintained, not vulnerable). Deprecation notices can be added to a published version after the fact, so cached notices older than 7 days are refetched. Run it after any dependency change to spot packages that should be upgraded or replaced.
- The gate helpers (`scripts/npm-registry.mjs`: lockfile parsing, publish-age classification, deprecation lookup, cache freshness rules) are unit-tested in `test/scripts/supply-chain.test.mjs` (`npm run test:scripts`, offline — `fetch` is stubbed). The fail-closed guarantees (unparsable lockfiles, unknown or garbage publish dates, failed fetches) are the point of the gates, so changes to that logic must keep those tests passing and add cases for new failure modes.

**Backend** (`test/backend/`, `node:test`): each test file runs in its own process with its own server instance on a free port (files run in parallel). Per file: check PostgreSQL is accepting connections (aborts with an error if not), sweep users left behind by a previously killed run (see state file below), start the local server, run the tests, then delete every throwaway user the file created (HTTP delete, psql fallback) and stop the server.

- `data.test.mjs` — one shared user for the file (created in `before`, deleted in `after`); the user is never mutated, so its session cookie stays valid. Covers the home page, unauthenticated access, account/category/transaction/scheduled-transaction CRUD.
- `auth.test.mjs` — one user per test (each test registers + activates + logs in its own throwaway user, because the tests need different user states). Covers register/activate/login, duplicate registration, invalid activation, wrong password, HTTP user delete, and enable-encryption + change-password (the regression test for the re-encryption fix).

Throwaway users are recorded in `build/test-state-<file>.json` (gitignored) as they are created and removed as they are cleaned up, so a hard-killed run (SIGKILL, reboot) cannot leak users — the next run sweeps them before proceeding. The `users` row delete cascades to `sources`, `entries`, `splits`, `transactions`, `scheduledtransactions`, `scheduledsplits`, `user_activations`, and `user_totp_backups`. The deletion itself is exercised through the API (`POST /data/userpreferences` with `action: "delete"`); psql is only the fallback. Requires a compiled `build/classes` (see Compile) and a `WebContent/WEB-INF/classes/config.properties` (see README.md).

**Frontend** (`WebContent/react-ui/`, Vitest + React Testing Library): component and logic tests, run with `npm --prefix WebContent/react-ui test`. Tests live in `src/test/`. Component tests call `mockApi()` (in `src/test/mock-api.js`) in `beforeEach` to replace the `api` methods with spies, then override per test (e.g. `api.accounts.list.mockResolvedValue(...)`); the real `api` module is tested in `api.test.js` against a stubbed global `fetch`. `src/test/setup.js` unmounts the DOM, unstubbed globals, and restores spies after every test (vitest runs without `globals`).

Add new tests in the matching location: `test/backend/*.test.mjs` for API coverage, `test/scripts/*.test.mjs` for the supply-chain gate scripts, `src/test/*.test.{js,jsx}` for frontend coverage. The server log for backend tests is written to `build/test-server.log`.

**Layout & theme** (`scripts/screenshot/layout-check.mjs`, `npm run test:layout`): jsdom has no layout engine and no real computed styles, so layout and colour questions are answered by measuring the real rendered page in Chrome. It logs in, then:

- measures the account/transaction splitter in **both** themes and fails when it is a bright stripe in dark mode or when it changes in light mode (the dark palette remaps utility classes one by one, so a class that is not listed silently stays light — see `index.css`);
- opens System → Preferences and fails when a control sticks out of the dialog, when a row's help button falls outside it, or when the selected value would be clipped; it also re-measures with the longest option selected, so an unusually long value cannot regress the layout.

It writes `/tmp/buddi-layout-check.png` (dark mode) and `/tmp/buddi-layout-check-prefs.png`, and restores the theme it found. Unlike the other two it is **not** part of `npm test`, because it needs a running server (see Run), a rebuilt UI (`npm --prefix WebContent/react-ui run build`), the system Chrome, and `BUDDI_TEST_PASSWORD` — run it by hand for any dialog, layout, or theme change. Add new rendered-page checks to the same script rather than starting a second one.

When measuring colours, note that Tailwind v4 reports them as `oklch()` and canvas `fillStyle` serializes that back unchanged; paint a 1x1 pixel and `getImageData` to get real sRGB.

## Test cases are required for every change

Every change — a new feature, a behaviour change, or a bugfix — ships with test
cases. There is no "too small to test" exemption, and none for changes that look
manual-only. Put the coverage in the matching location (`test/backend/*.test.mjs`
for API coverage, `src/test/*.test.{js,jsx}` for frontend coverage).

The test comes first:

1. Write the test **before** touching the implementation, and run it against the
   unmodified code to confirm it fails for the right reason — the missing
   behaviour, not a harness error.
2. Make the change.
3. Re-run the test and confirm it passes.

A change with no test, or with a test that was never seen failing, is not done.

The only exception is an explicit instruction from the user to skip tests. You may
ask whether the tests may be skipped, but you must not skip them until the user
confirms. Record the user's decision and the residual risk (in the commit message
or a doc), so the omission is a recorded, conscious choice rather than a silent
gap.

## Fixing a bug (standard process)

For every bug that is fixed, do not fix-and-pray. Follow this order every time (the test-first rule above applies to every change, not just bugs):

1. **Write a failing test first.** Before touching any source, add a regression test that reproduces the bug — in the matching location (`test/backend/*.test.mjs` for API coverage, `src/test/*.test.{js,jsx}` for frontend coverage) — then run it and verify it fails for the right reason (the bug, not a harness error). A fix without a failing-then-passing test is not done.
2. Check PostgreSQL is running (see above), then start the server (see Run).
3. **Recreate the bug with the live server** — drive the real flow over HTTP with the shared test account (or a throwaway account that is deleted after the test): log in, enable encryption, create data, trigger the failing operation — and capture the failure (HTTP status + response body, plus the server log at `/tmp/buddilive.log`).
4. Make the fix in the source, then recompile (see Compile) and restart the server.
5. **Verify the resolution** — first re-run the regression test from step 1 and confirm it now passes, then re-run the exact same scenario against the fixed server: HTTP 200 + expected data, encrypted fields decrypting correctly, and the DB state (e.g. the re-encrypted `encryption_key`).
6. Stop the server (see above). This is part of the default process, not optional.
7. Commit with a short description of what changed (see Commit messages). Do not commit changes to `WebContent/WEB-INF/classes/config.properties`.

## Commit messages

Keep commit messages to a one-line subject plus one or two high-level sentences describing what changed — no long itemized bodies. Details belong in the PR/issue description, not the commit body.

# Coding style

- Put `if`, `else if`, and `else` clauses on their own lines. Place `else if` and `else` on the line after the preceding block's closing brace, never on the same line as `}`.
- Always use a `{}` block for every `if` and `else if` condition and every `else` clause, even when the block contains only one statement.
- Never use deprecated methods. Use supported replacements when adding or changing code.
- Check warnings as well as errors during builds and verification. Investigate and address warnings introduced or exposed by a change.

```java
if (firstCondition) {
	firstAction();
}
else if (secondCondition) {
	secondAction();
}
else {
	defaultAction();
}
```
