/* Shared session helper for the browser/API harnesses (User Login epic, task
   E39.8; docs/auth/FRONTEND.md §11 - "All four harnesses authenticate").

   Since E39.5/E39.6 every /api/v1 route needs a session (a fail-closed
   allowlist in backend/authz.py: only the two health probes and login /
   forgot-password / reset-password are open), so an unauthenticated harness
   call answers 401 and an unauthenticated browser sees the LoginView instead
   of the shell. These are the things every harness needs, in one place:

     apiLogin()             the Node-side session - one POST /auth/login, the
                            Set-Cookie value kept for the run's API calls.
     installFetchSession()  every fetch() to the API carries that cookie. It
                            wraps global fetch and rewrites ONLY urls under
                            API, so the harnesses keep their existing
                            fetch(...) call sites verbatim (21 of them in
                            e2e.js) and the diff stays reviewable. A deliberate
                            probe still works: it is a url under API, so it
                            carries the session - which is what preserves its
                            intent (the observability check wants a 404, not a
                            401).
     uiSignIn(page)         the browser side - through the real LoginView, the
                            same path a user takes (E39.7's gate).
     uiLoginGate(page, check)  the gate as e2e check #0, reported through the
                            CALLING harness's own reporter.

   The password comes from the environment and is never written down (the
   seeded value is deliberately recorded nowhere in this repo - DESIGN.md).
   Every harness exits 2 with a clear message when it is missing, exactly as
   e2e/auth-gate-check.js already did.

   MIGRATION 0016 EMPTIED THE SEED. A freshly migrated database has 0 projects,
   0 stories, 0 tasks, 0 teams, 0 Members and 0 accounts - only the tenancy
   root - and the first-run bootstrap provisions the owner instead, so
   `bean.boss` / `maya.chen` no longer exist.

   SIGN-IN is handled: `provisionOwner()` mints an owner through bootstrap when
   the install is empty, so `apiLogin()`, `uiSignIn()` and `uiLoginGate()` work
   against a fresh database as well as a legacy one (BEANBOSS_PW is then not
   needed; on a legacy install that already has an account it still is).

   DATA is not. The seeded BOARD these harnesses assert against is gone, so
   their task, member and percentage expectations still need either a database
   built before 0016 or fixtures that create their own rows.

   They are also unrunnable in a clean clone regardless: `playwright` is not a
   declared dependency of this repo, so `node e2e/e2e.js` cannot resolve
   `require("playwright")`. Install the verification-only packages in ONE
   command (`npm i --no-save playwright mermaid jsdom` - separate --no-save
   installs prune each other) and then `npx playwright install chromium`. */

"use strict";

const crypto = require("node:crypto");

const BASE = process.env.BASE_URL || "http://localhost:3030";
// `API_BASE_URL` is restart-check.js's / bootstrap-check.js's own override for
// the API origin; honouring it here keeps the session helper and those harnesses
// pointed at the same service (otherwise the login would go to the default port
// while the harness talks to another).
const API = process.env.API_URL || process.env.API_BASE_URL || "http://localhost:8100";
const PASSWORD = process.env.BEANBOSS_PW;
/** The seeded Manager account (flagged #4: Bean Boss, and the workspace
 *  assignee). A harness that needs a different identity logs in itself. */
const SEEDED_LOGIN = process.env.BEANBOSS_LOGIN || "bean.boss";

/**
 * The identity this run actually signs in as. On a database built before
 * migration 0016 that is the seeded Manager. On a fresh install it is the owner
 * `provisionOwner()` mints below, whose password this module generates and keeps
 * in memory only - never written down, matching the rule above.
 */
let activeLogin = SEEDED_LOGIN;
let activePassword = null;

/** The session cookie for this run, once apiLogin() has resolved it. */
let sessionCookie = null;

function requirePassword(who) {
  if (activePassword || PASSWORD) return;
  console.error(
    `${who}: BEANBOSS_PW is not set, and this install already has an account so ` +
      `there is nothing to bootstrap. The seeded password is never recorded in ` +
      `the repo.`,
  );
  process.exit(2);
}

/**
 * Provision the first account on an EMPTY install, so the harness family works
 * against a freshly migrated database as well as a legacy one.
 *
 * Migration 0016 removed the seeded workspace: a fresh database has no accounts
 * to sign in as, and `POST /auth/bootstrap` is the only way to create one. If
 * bootstrap is available this mints an owner with a random password held only in
 * this process; if it is not (any install that already has an account) nothing
 * happens and the seeded login path is used exactly as before.
 *
 * Note this WRITES to whichever database the harness points at - the same kind
 * of side effect the harnesses already have by creating tasks and probe members.
 */
async function provisionOwner() {
  let status;
  try {
    const probe = await fetch(`${API}/api/v1/auth/bootstrap`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!probe.ok) return false;
    status = await probe.json();
  } catch {
    // API down, or not a BeanBoss service: leave the login path alone and let
    // the caller's own error surface.
    return false;
  }
  if (!status || status.available !== true) return false;

  const login = process.env.BEANBOSS_BOOTSTRAP_LOGIN || "harness.owner";
  activePassword = crypto.randomBytes(18).toString("base64url");
  const created = await fetch(`${API}/api/v1/auth/bootstrap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      login,
      display_name: "Harness Owner",
      password: activePassword,
    }),
  });
  if (!created.ok) {
    throw new Error(`bootstrap provisioning failed: ${created.status}`);
  }
  activeLogin = login;
  return true;
}

/** The Set-Cookie value(s) of a login response, as one Cookie header. */
function cookieOf(response) {
  const raw =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
  return raw.map((entry) => entry.split(";")[0]).join("; ");
}

/**
 * POST /auth/login and keep the cookie. Returns the /auth/me answer too -
 * callers that need the role or the member id (the ACL checks) read it from
 * there rather than decoding it themselves.
 */
async function apiLogin(login, password) {
  await provisionOwner();
  const useLogin = login ?? activeLogin;
  const usePassword = password ?? (activePassword || PASSWORD);
  requirePassword("harness-auth");
  const response = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: useLogin, password: usePassword }),
  });
  if (!response.ok) {
    throw new Error(`API login failed for ${useLogin}: ${response.status}`);
  }
  sessionCookie = cookieOf(response);
  const me = await apiJson("/api/v1/auth/me");
  return { cookie: sessionCookie, me };
}

/** Drop the session (a harness that restarts the API, or tests the gate). */
function clearSession() {
  sessionCookie = null;
}

function session() {
  return sessionCookie;
}

/** GET an API path with the session; throws on a non-2xx. */
async function apiJson(path) {
  const response = await fetch(`${API}${path}`, {
    headers: sessionCookie ? { Cookie: sessionCookie } : {},
  });
  if (!response.ok) throw new Error(`GET ${path} -> ${response.status}`);
  return response.json();
}

/**
 * Wrap global fetch so every request to the API carries the session cookie.
 * Idempotent, and scoped: a url outside API is passed through untouched.
 */
let fetchInstalled = false;
function installFetchSession() {
  if (fetchInstalled) return;
  fetchInstalled = true;
  const original = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => {
    const url = typeof input === "string" ? input : input?.url;
    if (typeof url !== "string" || !url.startsWith(API) || !sessionCookie) {
      return original(input, init);
    }
    const headers = new Headers(init.headers || {});
    if (!headers.has("Cookie")) headers.set("Cookie", sessionCookie);
    return original(input, { ...init, headers });
  };
}

/**
 * Sign in through the real LoginView (E39.7's gate): the field carries the
 * documented placeholder, submit posts, and the shell replaces the gate once
 * /auth/me resolves. Waits for the sidebar - the same signal
 * e2e/auth-gate-check.js uses.
 */
async function uiSignIn(page, login, password) {
  // On an empty install the gate opens on the BOOTSTRAP form, so #login-input
  // never appears until an account exists. Provisioning first is what makes the
  // browser path work against a fresh database.
  await provisionOwner();
  const useLogin = login ?? activeLogin;
  const usePassword = password ?? (activePassword || PASSWORD);
  requirePassword("harness-auth");
  await page.waitForSelector("#login-input", { timeout: 20000 });
  await page.fill("#login-input", useLogin);
  await page.fill("#password-input", usePassword);
  await page.click('button[type="submit"]');
  await page.waitForSelector("aside", { timeout: 20000 });
}

/**
 * The login gate as e2e check #0 (FRONTEND.md §11): an anonymous boot renders
 * the LoginView and replaces the shell - no sidebar, no false-zero workspace -
 * and a seeded account signs in. `check` is the calling harness's own reporter,
 * so the assertions land in its output rather than in this module's.
 */
async function uiLoginGate(page, check) {
  // Before the gate is asserted: on an empty install the LoginView opens on the
  // bootstrap form, so #login-input would never appear.
  await provisionOwner();
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#login-input", { timeout: 20000 });
  check(
    "auth gate #0: an anonymous boot renders the LoginView and no shell",
    (await page.getByRole("heading", { name: "Sign in" }).count()) === 1 &&
      (await page.locator("aside").count()) === 0,
  );
  await uiSignIn(page);
  check(
    "auth gate #0: a seeded account signs in and reaches the shell",
    (await page.locator("aside").count()) === 1,
  );
}

module.exports = {
  API,
  BASE,
  /** The seeded login, kept for callers that name it; the identity a run
   *  actually uses is whatever `provisionOwner()` resolved. */
  LOGIN: SEEDED_LOGIN,
  PASSWORD,
  apiJson,
  apiLogin,
  clearSession,
  installFetchSession,
  provisionOwner,
  session,
  uiLoginGate,
  uiSignIn,
};