/**
 * E2E security check - the localhost-only deployment model.
 *
 * Replaces the old startup-serving check, whose last two assertions expected a
 * wildcard CORS policy and a LAN-reachable API. Both were removed on purpose by
 * the 2026-12-11 security review, so asserting them would have been asserting
 * the vulnerability. This check asserts the posture that is actually deployed:
 *
 *   1. the API binds 127.0.0.1 only, and a LAN interface cannot reach it;
 *   2. an allowlisted localhost origin is echoed by CORS, and its mutations are
 *      not blocked by the Origin guard;
 *   3. an untrusted origin is NOT echoed - so a page cannot read the response -
 *      and its mutations are refused with 403 origin_not_allowed;
 *   4. an untrusted-origin page cannot read an AUTHENTICATED response, even
 *      though SameSite=Lax carries the session cookie on a same-site request;
 *   5. a normal authenticated local workflow still works end to end, including
 *      the one-shot first-run bootstrap that an empty install depends on.
 *
 * Hermetic by construction. The check starts its OWN service instance on a free
 * port against a scratch database in a temp directory (BEANBOSS_DB +
 * BEANBOSS_PORT), so it never stops a developer's running service, never writes
 * to data/beanboss.db, and on teardown signals only the process group it
 * spawned - never anything found by port scan. The account it bootstraps uses a
 * randomly generated password that is never logged, echoed, or written to disk.
 *
 * Preconditions: a Python environment with the project's dependencies (the
 * repo's .venv, or python3 on PATH). Playwright and its Chromium are resolved
 * normally - no executablePath - so `npm i --no-save playwright` followed by
 * `npx playwright install chromium` is all that is needed.
 *
 *   node e2e/bootstrap-check.js
 */
"use strict";

const { chromium } = require("playwright");
const { spawn, execSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const REPO_ROOT = path.join(__dirname, "..");
const API = "/api/v1";
/** The browser origin config.yaml allowlists. */
const ALLOWED_ORIGIN = "http://localhost:3030";
/** Deliberately not allowlisted, and not resolvable to anything real. */
const UNTRUSTED_ORIGIN = "http://untrusted.example";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, stepMs = 250) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let value = false;
    try {
      value = await predicate();
    } catch {
      value = false;
    }
    if (value) return true;
    if (Date.now() >= deadline) return false;
    await sleep(stepMs);
  }
}

/** An ephemeral port the OS says is free (closed again immediately). */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function pythonBin() {
  const venv = path.join(REPO_ROOT, ".venv", "bin", "python");
  return fs.existsSync(venv) ? venv : "python3";
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((entry) => entry && entry.family === "IPv4" && !entry.internal)
    .map((entry) => entry.address);
}

const LOOPBACK_PREFIXES = ["127.", "::1", "[::1]"];
const isLoopback = (address) =>
  LOOPBACK_PREFIXES.some((prefix) => address.startsWith(prefix));

/** Every address a LISTEN socket is bound to on this port, per lsof. */
function listeningAddresses(port) {
  let out = "";
  try {
    out = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`, { encoding: "utf8" });
  } catch {
    return []; // nothing listening (or lsof unavailable)
  }
  const found = [];
  const re = new RegExp(`TCP (\\S+?):${port} \\(LISTEN\\)`, "g");
  let match;
  while ((match = re.exec(out)) !== null) found.push(match[1]);
  return found;
}

/** "beanboss_session=abc; Path=/; HttpOnly" -> { name, value } */
function firstCookie(setCookieHeader) {
  const [pair] = String(setCookieHeader).split(";");
  const index = pair.indexOf("=");
  return index < 0 ? null : { name: pair.slice(0, index), value: pair.slice(index + 1) };
}

async function main() {
  /** [label, ok, note] where ok is true | false | null (could not evaluate). */
  const checks = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "beanboss-sec-"));
  const dbFile = path.join(tmp, "security-check.db");
  const logFile = path.join(tmp, "api.log");
  const apiPort = await freePort();
  const pagePort = await freePort();
  const apiBase = `http://127.0.0.1:${apiPort}${API}`;

  // Generated, used only in memory, and redacted from anything we print.
  const password = crypto.randomBytes(18).toString("base64url");
  const login = "security.check";

  let child = null;
  let browser = null;
  let pageServer = null;
  const redact = (text) => String(text).split(password).join("[redacted]");

  const apiFetch = (pathname, init = {}) =>
    fetch(apiBase + pathname, {
      ...init,
      headers: { "content-type": "application/json", ...(init.headers || {}) },
    });

  try {
    // ------------------------------------------------------------------
    // Start an isolated instance: scratch database, own port, own process
    // group. Nothing about the developer's running service is touched.
    // ------------------------------------------------------------------
    const logFd = fs.openSync(logFile, "a");
    child = spawn(pythonBin(), ["-m", "backend.serve"], {
      cwd: REPO_ROOT,
      env: { ...process.env, BEANBOSS_DB: dbFile, BEANBOSS_PORT: String(apiPort) },
      stdio: ["ignore", logFd, logFd],
      detached: true, // own process group => teardown can only signal ours
    });
    child.unref();

    const healthy = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${apiPort}${API}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return res.ok;
    }, 90000, 300);
    if (!healthy) {
      throw new Error(
        "isolated API never became healthy:\n" +
          redact(fs.readFileSync(logFile, "utf8").slice(-2000)),
      );
    }

    // 1. loopback bind ---------------------------------------------------
    const bound = listeningAddresses(apiPort);
    checks.push([
      "API listens on 127.0.0.1 only",
      bound.length > 0 && bound.every(isLoopback),
      `listeners: ${bound.join(", ") || "none found"}`,
    ]);

    // 2. LAN interface cannot reach it ------------------------------------
    const lans = lanAddresses();
    if (lans.length === 0) {
      checks.push([
        "LAN interface access fails",
        null,
        "no non-loopback IPv4 interface on this machine - UNVERIFIED",
      ]);
    } else {
      const notes = [];
      let allBlocked = true;
      for (const address of lans) {
        let reachable = false;
        try {
          const res = await fetch(`http://${address}:${apiPort}${API}/health`, {
            signal: AbortSignal.timeout(2500),
          });
          reachable = res.ok;
        } catch {
          reachable = false;
        }
        if (reachable) allBlocked = false;
        notes.push(`${address} ${reachable ? "REACHABLE" : "unreachable"}`);
      }
      checks.push(["LAN interface access fails", allBlocked, notes.join(", ")]);
    }

    // 3. allowlisted origin is echoed -------------------------------------
    const allowedRes = await apiFetch("/health", {
      headers: { Origin: ALLOWED_ORIGIN },
    });
    const allowedAcao = allowedRes.headers.get("access-control-allow-origin");
    const allowedCreds = allowedRes.headers.get("access-control-allow-credentials");
    checks.push([
      "allowlisted localhost origin is granted CORS",
      allowedAcao === ALLOWED_ORIGIN && allowedCreds === "true",
      `acao=${allowedAcao} credentials=${allowedCreds}`,
    ]);

    // 4. untrusted origin is not echoed -----------------------------------
    const untrustedRes = await apiFetch("/health", {
      headers: { Origin: UNTRUSTED_ORIGIN },
    });
    checks.push([
      "untrusted origin receives no CORS grant",
      untrustedRes.headers.get("access-control-allow-origin") === null,
      `acao=${untrustedRes.headers.get("access-control-allow-origin")}`,
    ]);

    // 5. untrusted-origin mutations are refused ---------------------------
    const mutations = [
      ["POST", "/projects", { name: "never created" }],
      ["PATCH", "/projects/project-nope", { name: "never renamed" }],
      ["DELETE", "/projects/project-nope", null],
    ];
    for (const [method, pathname, body] of mutations) {
      const res = await apiFetch(pathname, {
        method,
        headers: { Origin: UNTRUSTED_ORIGIN },
        body: body === null ? undefined : JSON.stringify(body),
      });
      let payload = {};
      try {
        payload = await res.json();
      } catch {
        payload = {};
      }
      checks.push([
        `untrusted-origin ${method} is refused with 403`,
        res.status === 403 && payload?.error?.code === "origin_not_allowed",
        `status=${res.status} code=${payload?.error?.code ?? "-"}`,
      ]);
    }

    // 6. allowlisted-origin mutations are NOT origin-blocked -------------
    // Unauthenticated, so 401 is expected; what matters is that it is not 403.
    const allowedMutation = await apiFetch("/projects", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN },
      body: JSON.stringify({ name: "never created" }),
    });
    checks.push([
      "allowlisted-origin mutation is not origin-blocked",
      allowedMutation.status !== 403,
      `status=${allowedMutation.status} (401 expected while unauthenticated)`,
    ]);

    // 7. first-run bootstrap + normal authenticated workflow -------------
    const offered = await (await apiFetch("/auth/bootstrap")).json();
    checks.push([
      "first-run bootstrap is offered on an empty install",
      offered?.available === true,
      `available=${offered?.available}`,
    ]);

    const bootstrapRes = await apiFetch("/auth/bootstrap", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN },
      body: JSON.stringify({ login, display_name: "Security Check", password }),
    });
    const setCookies = bootstrapRes.headers.getSetCookie?.() ?? [];
    const session = firstCookie(setCookies[0] ?? "");
    checks.push([
      "bootstrap creates the first account and opens a session",
      bootstrapRes.status === 200 && Boolean(session),
      `status=${bootstrapRes.status} cookie=${session ? session.name : "none"}`,
    ]);

    const second = await apiFetch("/auth/bootstrap", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN },
      body: JSON.stringify({
        login: "second.account",
        display_name: "Second",
        password,
      }),
    });
    checks.push([
      "bootstrap is one-shot (409 once an account exists)",
      second.status === 409,
      `status=${second.status}`,
    ]);

    const cookie = session ? `${session.name}=${session.value}` : "";
    const authed = (pathname, init = {}) =>
      apiFetch(pathname, {
        ...init,
        headers: { Origin: ALLOWED_ORIGIN, Cookie: cookie, ...(init.headers || {}) },
      });

    const me = await authed("/auth/me");
    const meBody = me.status === 200 ? await me.json() : {};
    // Role is resolved per request from the members table (decision D1), so it
    // arrives inside memberships[] rather than at the top level.
    const membership = (meBody?.memberships ?? [])[0] ?? {};
    checks.push([
      "the bootstrapped account is authenticated and is the Manager",
      me.status === 200 && membership.role === "manager",
      `status=${me.status} role=${membership.role ?? "-"} ` +
        `assignee=${membership.is_assignee} workspace=${membership.workspace_name ?? "-"}`,
    ]);

    // POST /projects takes the full Project model (the client supplies the id
    // and timestamps, as src/lib/ids.ts does in the browser), not a create dto.
    const projectName = "Security check project";
    const now = new Date().toISOString();
    const created = await authed("/projects", {
      method: "POST",
      body: JSON.stringify({
        id: "project-securitycheck",
        name: projectName,
        description: "",
        status: "active",
        progress: 0,
        created_at: now,
        updated_at: now,
      }),
    });
    const workspace = await authed("/workspace");
    const workspaceBody = workspace.status === 200 ? await workspace.json() : {};
    const visible = (workspaceBody?.projects ?? []).some(
      (project) => project.name === projectName,
    );
    checks.push([
      "normal authenticated local workflow works (create + read back)",
      created.status === 201 && workspace.status === 200 && visible,
      `create=${created.status} workspace=${workspace.status} visible=${visible}`,
    ]);

    // 8. an untrusted-origin page cannot READ an authenticated response ---
    // Server-side half: the same authenticated GET, from a non-allowlisted
    // origin, answers 200 but carries no CORS grant - so a browser must block
    // the page from reading it.
    const pageOrigin = `http://127.0.0.1:${pagePort}`;
    const authedUntrusted = await apiFetch("/auth/me", {
      headers: { Origin: pageOrigin, Cookie: cookie },
    });
    checks.push([
      "authenticated response carries no CORS grant for the untrusted origin",
      authedUntrusted.status === 200 &&
        authedUntrusted.headers.get("access-control-allow-origin") === null,
      `status=${authedUntrusted.status} acao=${authedUntrusted.headers.get("access-control-allow-origin")}`,
    ]);

    // Browser half: real CORS enforcement, with the session cookie present so
    // the request is genuinely authenticated (SameSite=Lax sends it same-site).
    const html =
      "<!doctype html><meta charset='utf-8'><title>untrusted</title>" +
      "<body>untrusted origin</body>";
    pageServer = http
      .createServer((req, res) => {
        res.setHeader("content-type", "text/html");
        res.end(html);
      })
      .listen(pagePort, "127.0.0.1");
    await waitFor(() => pageServer.listening, 5000, 50);

    // Standard Playwright browser resolution - no executablePath.
    browser = await chromium.launch();
    const context = await browser.newContext();
    if (session) {
      await context.addCookies([
        {
          name: session.name,
          value: session.value,
          // `url` alone, and deliberately no `path`: Playwright asserts
          // !(cookie.url && cookie.path) - supplying both is an error, and the
          // url already fixes the domain and the path.
          url: `http://127.0.0.1:${apiPort}`,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    }
    const page = await context.newPage();
    await page.goto(pageOrigin, { waitUntil: "domcontentloaded" });
    const readOutcome = await page.evaluate(async (url) => {
      try {
        const response = await fetch(url, { credentials: "include" });
        await response.text(); // reading is what CORS must prevent
        return `READ_OK:${response.status}`;
      } catch {
        return "BLOCKED";
      }
    }, `${apiBase}/auth/me`);
    checks.push([
      "untrusted-origin page cannot read the authenticated response",
      readOutcome === "BLOCKED",
      readOutcome,
    ]);

  } catch (error) {
    // A throw must not swallow the results: record it as a failed check so the
    // report below always prints what was established before it happened.
    checks.push([
      "the check ran to completion without throwing",
      false,
      String(error && error.message ? error.message : error),
    ]);
  } finally {
    // Tear down ONLY what this check started: the browser, the page server,
    // and the spawned process group. Never a port scan, never a stray PID.
    if (browser) await browser.close().catch(() => {});
    if (pageServer) pageServer.close();
    if (child && child.pid) {
      const group = -child.pid;
      try {
        process.kill(group, "SIGTERM");
      } catch {
        /* already gone */
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        try {
          process.kill(group, 0); // existence probe, no signal delivered
        } catch {
          break;
        }
        await sleep(150);
      }
      try {
        process.kill(group, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  let failed = 0;
  let unverified = 0;
  for (const [label, ok, note] of checks) {
    const mark = ok === true ? "PASS      " : ok === false ? "FAIL      " : "UNVERIFIED";
    console.log(`${mark}${label}${note ? `  (${note})` : ""}`);
    if (ok === false) failed += 1;
    else if (ok === null) unverified += 1;
  }
  const total = checks.length;
  console.log(
    failed === 0 && unverified === 0
      ? `SECURITY_CHECK_OK: all ${total} security checks passed`
      : `SECURITY_CHECK_FAIL: ${failed} failed, ${unverified} unverified, ` +
        `${total - failed - unverified} passed`,
  );
  process.exit(failed === 0 && unverified === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(
    "SECURITY_CHECK_FAIL: " + (error && error.message ? error.message : error),
  );
  process.exit(1);
});