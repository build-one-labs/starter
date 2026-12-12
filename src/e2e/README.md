# e2e — End-to-End tests (Playwright)

End-to-end tests for this application, driven by [Playwright](https://playwright.dev).
Tests run against the **full running stack** (Caddy + web-app + auth + backend),
not an isolated dev server.

## Prerequisites

1. **Stack running** — start it first; tests hit `http://localhost:8080`:
   ```bash
   b1 up
   ```
2. **Chromium**:
   ```bash
   yarn workspace e2e exec playwright install --with-deps chromium
   ```
3. **Credentials** — the suite authenticates as a **dedicated test user**, via
   that user's API key in `B1_E2E_API_KEY` (or `B1_E2E_API_KEY__<HOST>` when a
   workspace talks to more than one auth server). Store it centrally as an
   organization secret so every workspace and every CI run picks it up.

   **Why a dedicated user and not your own key.** A spec that asserts against
   data *owned by* a user and only visible to its owner passes or fails
   according to whose key is in the environment. A suite whose result depends on
   the machine it runs on cannot be trusted in either direction, so the identity
   is pinned.

   If `B1_E2E_API_KEY` is unset the suite falls back to your personal key
   (`B1_USER_API_KEY`) and **warns**. Every run prints the identity it used:
   ```
   [e2e] signed in as e2e@example.com (B1_E2E_API_KEY)
   ```
   ```bash
   b1 api-key check          # is this workspace's key valid at its auth server?
   ```
   To target another environment, set `E2E_BASE_URL` and the key for that auth
   server — see [`.env.example`](./.env.example).

## Running

**Run the suite in GitHub Actions rather than in your workspace.** A Codespace
or workspace has too little CPU and memory for the stack plus a browser: the
suite crawls there, times out, and slows the stack for everyone using it. Push
your branch and start the E2E workflow on it, with the specs your change touches
(or no `tests` for the whole suite):

```bash
git push -u origin HEAD
branch=$(git branch --show-current); since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run e2e.yml --ref "$branch" -f tests="tests/sanity/orders.spec.ts"
# Wait for *this* run: the newest one on the branch may be an older, finished one.
until run=$(gh run list --workflow e2e.yml --branch "$branch" --event workflow_dispatch --json databaseId,createdAt \
    -q "[.[] | select(.createdAt >= \"$since\")][0].databaseId") && [ -n "$run" ]; do sleep 5; done
gh run watch "$run" --exit-status   # then: gh run view "$run" --log-failed
```

Or start it from **Actions → E2E → Run workflow**. If `gh workflow run`
answers `HTTP 403: Resource not accessible by integration`, start it there.

A coding agent asks you before running more than the spec it is writing, and
recommends the workflow; answer "in the workspace" only on a machine with room
for it. See `node_modules/@buildone/swat-cli/knowledge/architecture_info/testing.md`,
"E2E Testing with Playwright".

In the workspace, against the running stack, run the spec you are writing:

```bash
# The spec you are writing
yarn workspace e2e test:e2e tests/smoke/app-loads.spec.ts

# Interactive UI mode (best for authoring)
yarn workspace e2e test:e2e:ui

# Open the last HTML report
yarn workspace e2e test:e2e:report

# Record a new test against the running app
yarn workspace e2e codegen
```

## How authentication works

A dedicated `setup` project (`setup/auth.setup.ts`) signs in once and saves the
browser session to `.auth/user.json` (gitignored). Every browser project depends
on `setup` and reuses that session through `storageState`, so individual tests
start already authenticated — no repeated logins. For tests that exercise login
itself, use the `LoginPage` page object directly.

Signing in has two paths, tried in order:

1. **The workspace API key.** A browser needs a cookie, and a key is a header —
   so the key is exchanged for one: the auth server issues a single-use,
   60-second handoff code (`/api/auth/mcp/handoff/issue`), and the app server's
   `/service/swat/mcp/sso` endpoint redeems it and forwards the `Set-Cookie`.
   This is the path a workspace uses: it signs in at the hosted auth server at
   `AUTH_URL`, where a password matches no user.
2. **The test user's form login**, via `LoginPage`, with `B1_E2E_USER_EMAIL`
   (default `e2e_test@build.one`) and `B1_E2E_USER_PASSWORD`. Right against an
   auth server you run yourself (`B1_LOCAL_AUTH_URL`) that has the test user,
   and for anyone holding real credentials for the environment they are
   pointing at.

If both fail the error names each attempt and why — including the API-key
variable it resolved and the status the auth server answered.

## Project structure

```
src/e2e/
├── playwright.config.ts   # config: baseURL, projects (setup + chromium), reporters
├── setup/auth.setup.ts    # one-time login → .auth/user.json
├── pages/                 # Page Object Model — one class per screen
│   ├── BasePage.ts        #   shared navigation/wait helpers
│   └── LoginPage.ts       #   /sign-in selectors + login() action
├── fixtures/test.ts       # extended `test` exposing page objects as fixtures
├── utils/env.ts           # typed env accessors (baseURL, system-user creds)
├── utils/session.ts       # API key → browser session handoff
└── tests/
    ├── smoke/             # quick validation of critical paths
    ├── sanity/            # basic functionality verification
    └── regression/        # comprehensive feature coverage
```

## Writing a test (Page Object Model)

1. **Add a page object** under `pages/` — one class per screen, extending
   `BasePage`, exposing locators and high-level actions (not raw selectors in
   tests). Prefer `name`, role, or text selectors; add `data-testid` to the
   component when a stable hook is needed.
2. **Expose it as a fixture** in `fixtures/test.ts` if tests will use it often.
3. **Write the spec** under the appropriate `tests/<suite>/` folder, importing
   `{test, expect}` from `../../fixtures/test`:

   ```ts
   import {test, expect} from '../../fixtures/test';

   test('opens the dashboard', async ({page}) => {
     await page.goto('/');
     await expect(page).not.toHaveURL(/\/sign-in/);
   });
   ```

## CI

`.github/workflows/e2e.yml` runs the suite on a GitHub runner, nightly and on
demand. A run starts the whole stack with empty Postgres databases on the
runner, imports fresh data, serves a production build of the web-app (the
`web-app-mode` input switches to the dev server) and runs what the `tests`
input names against `http://localhost:8080`; the `workers` input tunes
Playwright's concurrency. The HTML report, JUnit XML, stack diagnostics and
failure traces are kept as the run's `e2e-results-<run id>-<attempt>` artifact
for seven days.

Is a test flaky? Run it alone with `tests` set to
`tests/sanity/orders.spec.ts --repeat-each=10 --retries=0`.

The run needs `AUTH_URL` and `B1_ORG_API_KEY` in the repository's Actions
secrets; everything else it needs is fetched from the secret store with them.
A scheduled run in a repository that has not provisioned that pair yet ends
early with a notice rather than a failure.

## Notes

- There is intentionally **no Playwright `webServer`** block — the app must be
  served by the full stack (`b1 up`). A bare `nuxt dev` would bypass Caddy/auth.
- Cross-browser (Firefox/WebKit) projects are scaffolded but disabled — see the
  commented projects in `playwright.config.ts`.
