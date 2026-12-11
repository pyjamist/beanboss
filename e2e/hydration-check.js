/* Dev-mode hydration check: load the app with a saved "light" theme and report
   whether React logs a <html data-theme> hydration mismatch. Run against a
   `next dev` server (the warning is development-only):
       BASE_URL=http://localhost:3030 BEANBOSS_PW=… node e2e/hydration-check.js
   Exit 0 = theme applied and no hydration warning; 1 = hydration warning found.

   E39.8 (docs/auth/FRONTEND.md §11): the auth gate is part of what must hydrate
   cleanly, so BOTH phases are observed.

   Phase 1 - the anonymous boot, which is the hydration surface itself. The auth
   slice's server snapshot is the `unknown` constant, so the server renders
   AuthBootScreen's skeleton and the client hydrates into it before the probe
   resolves into the LoginView. That is exactly §11's requirement: "the LoginView
   must not introduce a hydration mismatch (auth state starts unknown →
   skeleton)". A fresh context has no session cookie, so this phase always runs.

   Phase 2 - the signed-in shell. Signing in is a client-side transition (no new
   server render), so it cannot produce a hydration warning; what it DOES exercise
   is the surface that mounts only once authed: `useCapabilities()` in every
   gated view and the accounts/workspace slices in the store. The check asserts
   the warning counts do not GROW across the transition, which is how an
   unstable `getServerSnapshot` (React: "should be cached to avoid an infinite
   loop") shows up there. §11 also asks that all four harnesses authenticate,
   and this is the one that had no API calls to protect. */
const { chromium } = require("playwright");
const { apiLogin, uiSignIn } = require("./harness-auth");
const BASE = process.env.BASE_URL || "http://localhost:3030";

(async () => {
  // Exits 2 with a clear message when BEANBOSS_PW is missing (the seeded value is
  // never recorded in the repo) - same contract as the other three harnesses.
  await apiLogin();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const msgs = [];
  page.on("console", (m) => msgs.push(m.text()));
  page.on("pageerror", (e) => msgs.push(String(e)));
  await page.addInitScript(() => {
    try {
      localStorage.setItem("beanboss.theme", "light");
    } catch (e) {
      /* ignore */
    }
  });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500); // dev hydration is slower; allow it to settle

  const report = () => ({
    hydration: msgs.filter((t) => /hydrat/i.test(t)),
    // Also catch unstable useSyncExternalStore server snapshots (React warns
    // "The result of getServerSnapshot should be cached to avoid an infinite
    // loop") - these fire in the dev console during hydration.
    snapshot: msgs.filter((t) => /getServerSnapshot|infinite loop/.test(t)),
  });

  const phase1 = report();
  const attr = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  // The gate must actually have rendered for phase 1 to be the LoginView test
  // §11 asks for (a stale session cookie in the context would skip it).
  const gateRendered = (await page.locator("#login-input").count()) >= 1;

  // Phase 2: sign in through the real LoginView and let the shell settle.
  await uiSignIn(page);
  await page.waitForTimeout(1500);
  const phase2 = report();
  const shellRendered = (await page.locator("aside").count()) >= 1;

  console.log("DATA_THEME=" + attr);
  console.log("PHASE1_GATE_RENDERED=" + gateRendered);
  console.log("PHASE2_SHELL_RENDERED=" + shellRendered);
  console.log("HYDRATION_MSG_COUNT=" + phase1.hydration.length);
  console.log("SNAPSHOT_MSG_COUNT=" + phase1.snapshot.length);
  console.log("PHASE2_HYDRATION_MSG_COUNT=" + phase2.hydration.length);
  console.log("PHASE2_SNAPSHOT_MSG_COUNT=" + phase2.snapshot.length);
  if (phase1.hydration.length) {
    console.log("SAMPLE=" + phase1.hydration[0].slice(0, 240));
  }
  if (phase1.snapshot.length) {
    console.log("SNAPSHOT_SAMPLE=" + phase1.snapshot[0].slice(0, 240));
  }
  const ok =
    attr === "light" &&
    gateRendered &&
    shellRendered &&
    phase1.hydration.length === 0 &&
    phase1.snapshot.length === 0 &&
    phase2.hydration.length === phase1.hydration.length &&
    phase2.snapshot.length === phase1.snapshot.length;
  console.log(ok ? "RESULT=OK" : "RESULT=WARNING");
  await browser.close();
  process.exit(ok ? 0 : 1);
})().catch((err) => {
  console.error("CHECK_ERROR=" + String(err).slice(0, 300));
  process.exit(2);
});
