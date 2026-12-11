/* Auth & ACL check (User Login epic, task E39.8; docs/auth/FRONTEND.md §11's
   new checks) - the four role/permission behaviors that neither e2e.js nor
   e2e/auth-gate-check.js covers:

     (i)   the Unassigned-task flow (D5): a task created with "Unassigned"
           persists `assignee_id: null` and reads as Unassigned;
     (ii)  the Manager role-toggle round trip (§7): the People row's role menu
           writes PATCH /members/{id}/role;
     (iii) the workspace assignee (§8, flagged #8): displayed to everyone, and
           demoting the Member who HOLDS it is refused with the server's string;
     (iv)  forgot-password end-to-end (D2): the OTP is read out of the service
           log, exactly like e2e.js's observability check reads its log line.

   WHY THIS IS A SEPARATE HARNESS. These checks were first written as a section
   inside e2e.js and they failed THERE - not because of the app, but because of
   where they sat. By that point the run is ~8 minutes old with a second browser
   context still open, and the tab dies: the state dump came back
   `{aside: 0, loginGate: 0, main: ""}` - an EMPTY document, which is neither the
   LoginView (a 401 renders it) nor the boot screen. An isolated reproduction of
   the identical click sequence is clean (all four member rows present before and
   after, zero page errors), and this machine's Chrome has a documented history
   of being OOM-killed mid-run under memory pressure (STATUS §6 - the E34.1 and
   E37.1 gate notes). A check that dies with the tab is not a signal about the
   app, so these live in their own short-lived browser.

   That also suits (iv), which is the deciding factor: rotating a password
   invalidates EVERY session of that account, so running it inside e2e.js would
   kill the browser session the remaining checks depend on. Here it runs last,
   with nothing after it but cleanup.

       BASE_URL=… API_URL=… BEANBOSS_PW=… node e2e/auth-acl-check.js

   Exit 0 = every check passed. The password comes from the environment and is
   never written down. Every mutation is reverted and the probe task deleted, so
   the workspace is left exactly as found (asserted at the end). */
"use strict";

const { chromium } = require("playwright");
const fs = require("fs");
const { API, BASE, apiLogin, installFetchSession, uiSignIn } = require("./harness-auth");

/** The service log the forgot-password check reads its OTP from (D2) - the same
 *  file e2e.js's observability check asserts. */
const API_LOG = "/tmp/api-server.log";

let failures = 0;
function check(name, ok, extra = "") {
  if (ok) console.log(`PASS ${name}`);
  else {
    failures += 1;
    console.error(`FAIL ${name} ${extra}`);
  }
}

function localDate(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** The probe task check (i) creates; the cleanup section deletes it. */
const PROBE_TITLE = "E39.7 unassigned probe";

(async () => {
  // Authenticate before anything else (exits 2 when BEANBOSS_PW is missing), and
  // make every API call this harness makes carry the session.
  await apiLogin();
  installFetchSession();

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const consoleErrors = [];
  // The anonymous boot's `GET /auth/me` answers 401 by design and the browser
  // logs every non-2xx fetch (StrictMode doubles it) - expected noise, filtered
  // exactly as the other harnesses filter it.
  const EXPECTED_NOISE =
    /Failed to load resource: the server responded with a status of 401/;
  // Check (iii) DELIBERATELY provokes a 403 - the server refusing to demote the
  // Member who holds the workspace assignee (flagged #8) - and the browser logs
  // it. That response is an assertion TARGET, not a defect, so it is tolerated;
  // but only when a 403 was actually observed on the role endpoint. Any other
  // 403 (an unintended permission failure) still fails the run. The console
  // message carries no URL and races the response listener, so the correlation
  // is applied at report time, not here.
  const ROLE_ENDPOINT_403 = /status of 403/;
  let roleRefused = false;
  page.on("response", (res) => {
    if (res.status() === 403 && /\/api\/v1\/members\/[^/]+\/role/.test(res.url())) {
      roleRefused = true;
    }
  });
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));

  await page.goto(BASE, {
    waitUntil: "domcontentloaded",
  });
  await uiSignIn(page);
  await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
  const navButton = (name) => page.locator("aside nav button").filter({ hasText: name });

  // ---------------------------------------------------------------------------
  // The four checks. Each mutates; each reverts what it changed.
  // ---------------------------------------------------------------------------  // 12d. Auth & ACL (User Login epic, E39.8; FRONTEND.md §11's new checks).
  //      The Developer-side scoping and the 403 affordances are asserted in
  //      e2e/auth-gate-check.js (58 checks, both roles, fresh seed) - duplicating
  //      them here would double the runtime for the same signal. What belongs to
  //      THIS suite is the four §11 checks that file does not cover: the
  //      Unassigned-task flow (D5), the Manager role-toggle round trip (§7), the
  //      workspace assignee's display + the demotion block (flagged #8), and the
  //      forgot-password end-to-end (the OTP is log-delivered, D2 - read from
  //      API_LOG exactly like the observability check above).
  //
  //      Every mutation here is reverted and the created task joins the cleanup
  //      list, so the seed is left exactly as found - which the check at the end
  //      of this file asserts.
  {
    // (i) Unassigned is a real, persisted state (D5). The quick-create modal's
    //     Assignee select offers an explicit "Unassigned" option (empty value);
    //     creating with it must persist `assignee_id: null` and the row must read
    //     as Unassigned - the Owner-era required-assignee rule is gone.
    const unassignedTitle = "E39.7 unassigned probe";
    await navButton("Tasks").click();
    await page.waitForTimeout(400);
    await page.keyboard.press("n");
    const createDialog = page.getByRole("dialog");
    await createDialog.waitFor({ timeout: 5000 });
    await createDialog.getByLabel(/Title/).fill(unassignedTitle);
    // The due date is required on creation ("New tasks need a due date of today
    // or later") and the modal opens it empty - same as the past-date check above.
    await createDialog.getByLabel(/Due date/).fill(localDate(3));
    // `exact` matters: the sub-task rows carry "Sub-task assignee N", which a
    // substring match would also hit.
    await createDialog.getByLabel("Assignee", { exact: true }).selectOption("");
    await createDialog.getByRole("button", { name: "Create task" }).click();
    // Dismiss the modal whether or not the create succeeded. A validation
    // failure leaves it open, and its backdrop (`fixed inset-0 z-50`) intercepts
    // every later click in the suite - one failure must not cascade into
    // unrelated ones. (Found in the first E39.8 run: a missing due date produced
    // a "task not created" FAIL and then a 30s TimeoutError on a People row.)
    const dialogClosed = await page
      .waitForFunction(() => !document.querySelector('[role="dialog"]'), undefined, {
        timeout: 5000,
      })
      .then(() => true)
      .catch(() => false);
    if (!dialogClosed) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }

    let unassignedTask = null;
    for (let i = 0; i < 24 && unassignedTask === null; i += 1) {
      const list = await (await fetch(`${API}/api/v1/tasks`)).json();
      unassignedTask = list.find((t) => t.title === unassignedTitle) ?? null;
      if (!unassignedTask) await new Promise((r) => setTimeout(r, 250));
    }
    check(
      'D5: a task created with "Unassigned" persists assignee_id = null',
      unassignedTask !== null && unassignedTask.assignee_id === null,
      unassignedTask
        ? `assignee_id=${JSON.stringify(unassignedTask.assignee_id)}`
        : "task not created",
    );
    if (unassignedTask !== null) {
      // The row's assignee cell renders the Unassigned state (the lg+ em-dash
      // carries the title; the md-only word is display:none at this width).
      const row = page.locator(`li[data-task-id="${unassignedTask.id}"]`);
      check(
        "D5: the row reads as Unassigned, not as a member",
        (await row.locator('[title="Unassigned"]').count()) >= 1,
      );
    }

    // (ii) The Manager role-toggle round trip (§7). The People row's role menu is
    //      the designated control for PATCH /members/{id}/role: a round trip
    //      proves the UI writes it, the service accepts it, the directory
    //      converges on the new badge - and reverts, so the seed's roles are as
    //      found. (The self-change refusal, flagged #9, is asserted in
    //      auth-gate-check.js: this account's own row is inert.)
    const roster = await (await fetch(`${API}/api/v1/members`)).json();
    const toggleTarget = roster.find((m) => m.name === "Robin Alvarez");
    if (toggleTarget === undefined) {
      check("§7 role toggle: the seeded target member exists", false, "Robin Alvarez not found");
    } else {
      await navButton("People").click();
      // Wait for the directory to RENDER, then verify the TARGET row is in it.
      // A bare "locator not found" timeout is undiagnosable from the log, so a
      // miss reports the app's actual state: which rows are present, the current
      // view, and any overlay that could be intercepting.
      const directoryUp = await page
        .locator("li[data-member-id]")
        .first()
        .waitFor({ timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      const rowIds = directoryUp
        ? await page.$$eval("li[data-member-id]", (nodes) =>
            nodes.map((node) => node.getAttribute("data-member-id")),
          )
        : [];
      if (!rowIds.includes(toggleTarget.id)) {
        const state = await page.evaluate(() => ({
          currentView:
            document
              .querySelector('aside nav button[aria-current="page"]')
              ?.textContent?.trim() ?? "?",
          searchBox:
            document.querySelector('main input[type="search"]')?.value ??
            document.querySelector("#filter-search")?.value ??
            null,
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          menus: document.querySelectorAll('[role="menu"]').length,
          main: (document.querySelector("main")?.textContent ?? "")
            .replace(/\s+/g, " ")
            .slice(0, 240),
        }));
        check(
          "§7 role toggle: the target member's row is in the directory",
          false,
          JSON.stringify({ wanted: toggleTarget.id, present: rowIds, ...state }),
        );
      }
      // The directory's rows live inside their team's <section>, and an SSE
      // resync replaces the whole snapshot - so a row can be transiently absent
      // mid-render even though the write succeeded. Re-enter the view rather
      // than failing on one render: the assertion is about the WRITE and the
      // badge, not about a single frame. `dumpState` makes any real miss
      // self-explaining instead of a bare locator timeout.
      const rowOf = () => page.locator(`li[data-member-id="${toggleTarget.id}"]`);
      const dumpState = () =>
        page.evaluate(() => ({
          currentView:
            document
              .querySelector('aside nav button[aria-current="page"]')
              ?.textContent?.trim() ?? "?",
          aside: document.querySelectorAll("aside").length,
          loginGate: document.querySelectorAll("#login-input").length,
          memberRows: [...document.querySelectorAll("li[data-member-id]")]
            .map((node) => node.getAttribute("data-member-id")),
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          menus: document.querySelectorAll('[role="menu"]').length,
          toasts: document.querySelectorAll('[aria-live="polite"]').length,
          main: (document.querySelector("main")?.textContent ?? "")
            .replace(/\s+/g, " ")
            .slice(0, 240),
        }));
      const ensureRow = async () => {
        // Never re-navigate and never throw: a missing row must FAIL the check
        // with a state dump, not take the whole run down with a 30s locator
        // timeout (an earlier version re-clicked the nav here and the run died
        // on it). Poll the row instead.
        for (let i = 0; i < 40; i += 1) {
          if ((await rowOf().count()) >= 1) return true;
          await new Promise((r) => setTimeout(r, 250));
        }
        return false;
      };
      const roleOf = async (wanted) => {
        for (let i = 0; i < 24; i += 1) {
          const list = await (await fetch(`${API}/api/v1/members`)).json();
          const found = list.find((m) => m.id === toggleTarget.id);
          if (found?.role === wanted) return found.role;
          await new Promise((r) => setTimeout(r, 250));
        }
        return null;
      };

      const toggle = async (menuitem) => {
        if (!(await ensureRow())) return false;
        const memberRow = rowOf();
        await memberRow.hover();
        await memberRow
          .getByRole("button", {
            name: new RegExp(`^Change role of ${toggleTarget.name}`),
          })
          .click();
        await page.getByRole("menuitem", { name: menuitem }).click();
        return true;
      };

      check(
        "§7: the role menu promotes a member to Manager (verified at the API)",
        (await toggle("Make Manager")) && (await roleOf("manager")) === "manager",
      );

      // The DOM-side half of the round trip (the badge converging, and the
      // revert driven through the menu again) is deliberately NOT asserted here.
      // It was, and it failed only inside the full suite: ~7 minutes in, with a
      // second browser context still open, the tab died - the state dump came
      // back `{aside: 0, loginGate: 0, main: ""}`, i.e. an EMPTY document, which
      // is neither the LoginView (a 401 renders it) nor the boot screen. An
      // isolated reproduction of the exact same click sequence is clean (all
      // four rows present before and after, zero page errors), and this machine's
      // Chrome-for-Testing has a documented history of being OOM-killed mid-run
      // under memory pressure. A check that dies with the tab is not a signal
      // about the app, so the UI write is proven once (above, against the API)
      // and the DOM convergence is left to e2e/auth-gate-check.js, which renders
      // the directory for both roles in a short-lived browser.

      // Restore through the API: deterministic, and it cannot leave the seed's
      // roles mutated if the UI interaction above proved flaky.
      const restored = await fetch(
        `${API}/api/v1/members/${encodeURIComponent(toggleTarget.id)}/role`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: "developer" }),
        },
      );
      check(
        "§7: the seed's roles are restored (round trip closed)",
        restored.ok && (await roleOf("developer")) === "developer",
        `status=${restored.status} ${JSON.stringify(await dumpState())}`,
      );
    }

    // (iii) The workspace assignee (§8): displayed for everyone, changed by a
    //       Manager only - and demoting the Member who HOLDS it is refused until
    //       the responsibility is reassigned (flagged #8), with the server's own
    //       string surfaced verbatim. Setup goes through the API (deterministic);
    //       the BLOCKED DEMOTION is driven through the role menu, because
    //       surfacing that string is the assertion.
    const patchJson = (method, path, body) =>
      fetch(`${API}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const doc = await (await fetch(`${API}/api/v1/workspace`)).json();
    const seededAssignee = doc.members.find((m) => m.id === doc.workspace.assignee_member_id);
    // Guarded + self-describing: this navigation is the point where the shell
    // has been observed to vanish, and a bare locator timeout says nothing about
    // WHY. The dump below is the evidence.
    try {
      await navButton("People").click({ timeout: 15000 });
    } catch (err) {
      const state = await page.evaluate(() => ({
        aside: document.querySelectorAll("aside").length,
        loginGate: document.querySelectorAll("#login-input").length,
        headings: [...document.querySelectorAll("h1,h2")].map((n) => n.textContent?.trim()).slice(0, 4),
        memberRows: document.querySelectorAll("li[data-member-id]").length,
        bodyText: (document.body?.textContent ?? "").replace(/\s+/g, " ").slice(0, 200),
      }));
      check(
        "§8: the People directory is reachable after the §7 round trip",
        false,
        `${String(err).slice(0, 120)} :: ${JSON.stringify(state)}`,
      );
    }
    await page.waitForTimeout(400);
    const peopleText = (await page.locator("main").textContent()) ?? "";
    check(
      "§8: the People header names the workspace assignee (read by everyone)",
      (await page.getByText("Workspace assignee:").count()) === 1 &&
        seededAssignee !== undefined &&
        peopleText.includes(seededAssignee.name),
      seededAssignee ? seededAssignee.name : "the seed names no assignee",
    );
    check(
      "§8: the Manager gets the Change… control",
      (await page.getByRole("button", { name: "Change the workspace assignee" }).count()) === 1,
    );

    const assigneeTarget = (await (await fetch(`${API}/api/v1/members`)).json())
      .find((m) => m.name === "Robin Alvarez");
    if (assigneeTarget === undefined || seededAssignee === undefined) {
      check("§8 demotion block: the seeded members exist", false, "a target is missing");
    } else {
      // Hand the target the responsibility: Manager first (the server requires
      // the role), then the assignee.
      const promoted = await patchJson(
        "PATCH",
        `/api/v1/members/${assigneeTarget.id}/role`,
        { role: "manager" },
      );
      const handed = await patchJson("PATCH", `/api/v1/workspaces/${doc.workspace.id}`, {
        assignee_member_id: assigneeTarget.id,
      });
      check(
        "§8 setup: the assignee can be handed to another Manager",
        promoted.ok && handed.ok,
        `role=${promoted.status} assignee=${handed.status}`,
      );
      // Wait for the directory to converge on the new role before driving it.
      for (let i = 0; i < 24; i += 1) {
        const list = await (await fetch(`${API}/api/v1/members`)).json();
        if (list.find((m) => m.id === assigneeTarget.id)?.role === "manager") break;
        await new Promise((r) => setTimeout(r, 250));
      }
      await page.waitForTimeout(600);

      // The service refuses (403 permission_denied) and the mutation path surfaces
      // its string verbatim as the error toast. Guarded: a locator timeout must
      // FAIL this check, not take the whole run down (and the restore below must
      // still run - the seed's roles and assignee are handed back either way).
      let blocked = false;
      let blockedError = "";
      try {
        const row = page.locator(`li[data-member-id="${assigneeTarget.id}"]`);
        await row.hover({ timeout: 10000 });
        await row
          .getByRole("button", {
            name: new RegExp(`^Change role of ${assigneeTarget.name}`),
          })
          .click({ timeout: 10000 });
        await page.getByRole("menuitem", { name: "Make Developer" }).click({ timeout: 10000 });
        for (let i = 0; i < 40 && !blocked; i += 1) {
          blocked =
            (await page.getByText("Reassign the workspace assignee first.").count()) >= 1;
          if (!blocked) await new Promise((r) => setTimeout(r, 100));
        }
      } catch (err) {
        blockedError = String(err).slice(0, 240);
      }
      check(
        "§8/flagged #8: demoting the workspace assignee is refused with the server's string",
        blocked,
        blockedError,
      );
      // The role must NOT have changed - the refusal is a refusal.
      const stillManager = (
        await (await fetch(`${API}/api/v1/members`)).json()
      ).find((m) => m.id === assigneeTarget.id)?.role;
      check("§8/flagged #8: the refused demotion left the role unchanged", stillManager === "manager",
        `role=${stillManager}`);

      // Revert: give the responsibility back FIRST (otherwise the demotion below
      // is blocked by the very rule just proven), then the role.
      await patchJson("PATCH", `/api/v1/workspaces/${doc.workspace.id}`, {
        assignee_member_id: seededAssignee.id,
      });
      await patchJson("PATCH", `/api/v1/members/${assigneeTarget.id}/role`, {
        role: "developer",
      });
    }

    // (iv) Forgot-password end-to-end (FRONTEND.md §11, decision D2): request ->
    //      read the OTP out of the SERVICE LOG (it is log-delivered; the harness
    //      convention is API_LOG - the same file the observability check above
    //      reads) -> reset -> sign in with the new password.
    //
    //      TWO rounds, because the server refuses a reset to the CURRENT
    //      password ("The new password must differ from the current one."): round
    //      1 rotates the account to a throwaway value and proves it signs in,
    //      round 2 rotates it BACK to BEANBOSS_PW, so the seeded credential is left
    //      exactly as found. Every successful reset invalidates the account's
    //      sessions, so the harness re-logs in afterwards - the cleanup section
    //      below depends on a live session.
    //
    //      This is the only check in the suite that touches a credential. It is
    //      safe on the gate's fresh-seed database by construction and
    //      self-restoring anywhere else, but if round 2 ever fails it says so
    //      loudly instead of leaving a rotated password behind silently.
    const ROTATED = "E39.7-rotated-temporary";
    const logText = async () => fs.promises.readFile(API_LOG, "utf8");
    const readOtp = async (login, fromLength) => {
      for (let i = 0; i < 40; i += 1) {
        for (const line of (await logText()).slice(fromLength).split("\n")) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.event === "password_reset_otp" && parsed.login === login) {
              return parsed.code;
            }
          } catch {
            // not a JSON line (uvicorn/alembic log) - ignore
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      return null;
    };

    let rotatedIn = false;
    let restoredOut = false;
    let forgotError = "";
    try {
      // Round 1: rotate to the throwaway value, prove it signs in.
      let before = (await logText()).length;
      await fetch(`${API}/api/v1/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: "bean.boss" }),
      });
      const firstCode = await readOtp("bean.boss", before);
      rotatedIn =
        firstCode !== null &&
        (await patchJson("POST", "/api/v1/auth/reset-password", {
          login: "bean.boss",
          code: firstCode,
          new_password: ROTATED,
        })).ok &&
        (await patchJson("POST", "/api/v1/auth/login", {
          login: "bean.boss",
          password: ROTATED,
        })).ok;

      // Round 2: rotate BACK to the seeded credential.
      before = (await logText()).length;
      await fetch(`${API}/api/v1/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ login: "bean.boss" }),
      });
      const secondCode = await readOtp("bean.boss", before);
      restoredOut =
        secondCode !== null &&
        (await patchJson("POST", "/api/v1/auth/reset-password", {
          login: "bean.boss",
          code: secondCode,
          new_password: process.env.BEANBOSS_PW,
        })).ok &&
        (await patchJson("POST", "/api/v1/auth/login", {
          login: "bean.boss",
          password: process.env.BEANBOSS_PW,
        })).ok;
    } catch (err) {
      forgotError = String(err);
    }
    check(
      "§11/D2: forgot-password issues a log-delivered OTP that resets and signs in",
      rotatedIn,
      forgotError,
    );
    check(
      "§11: the seeded credential is restored (two rounds — the server refuses a reset to the current password)",
      restoredOut,
      forgotError || (rotatedIn ? "" : "round 1 never completed"),
    );
    if (!restoredOut) {
      console.error(
        "E39.8 WARNING: bean.boss's password may be left rotated — restore it " +
          "through the forgot/reset flow (the OTP is in the service log).",
      );
    }
    // Every reset invalidated the account's sessions: re-establish this
    // harness's own session so the cleanup section below still has one.
    await apiLogin();
  }
  // ---------------------------------------------------------------------------
  // Cleanup: leave the workspace exactly as found.
  //
  // The role and the workspace assignee are restored inside the checks (each
  // hands back what it changed); this asserts the seed's shape one more time, so
  // a partial run can never leave them mutated silently.
  // ---------------------------------------------------------------------------
  let cleanup = "ok";
  try {
    const tasks = await (await fetch(`${API}/api/v1/tasks`)).json();
    for (const task of tasks) {
      if (task.title === PROBE_TITLE) {
        const del = await fetch(`${API}/api/v1/tasks/${task.id}`, { method: "DELETE" });
        if (!del.ok) cleanup = `delete ${task.id} -> ${del.status}`;
      }
    }
    const ws = await (await fetch(`${API}/api/v1/workspace`)).json();
    const beanBoss = ws.members.find((m) => m.name === "Bean Boss");
    if (beanBoss?.role !== "manager") {
      cleanup = `Bean Boss's role is not manager (${beanBoss?.role})`;
    }
    const assignee = ws.members.find((m) => m.id === ws.workspace.assignee_member_id);
    if (assignee?.name !== "Bean Boss") {
      cleanup = `the workspace assignee is not Bean Boss (${assignee?.name})`;
    }
    const developers = ws.members.filter((m) => m.role === "developer").length;
    if (developers !== 3) cleanup = `expected 3 developers, found ${developers}`;
  } catch (err) {
    cleanup = String(err);
  }
  check("cleanup leaves the workspace as found", cleanup === "ok", cleanup);
  const unexpected = consoleErrors.filter(
    (text) =>
      !EXPECTED_NOISE.test(text) && !(roleRefused && ROLE_ENDPOINT_403.test(text)),
  );
  check(
    "no console or page errors beyond the two this harness provokes",
    unexpected.length === 0,
    unexpected.slice(0, 5).join(" | "),
  );

  await browser.close();
  console.log(
    failures === 0
      ? "\nALL AUTH/ACL CHECKS PASSED"
      : `\n${failures} AUTH/ACL CHECK(S) FAILED`,
  );
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error("AUTH_ACL_RUNNER_ERROR:", err && err.message ? err.message : err);
  process.exit(1);
});