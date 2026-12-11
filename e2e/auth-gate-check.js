/* Auth-gate + role-matrix check (User Login epic, task E39.7).
 *
 * Three sections:
 *
 *   1. ANONYMOUS - the boot renders the LoginView and replaces the shell; a
 *      wrong password shows the server's generic string; nothing leaks.
 *   2. PER ROLE - both seeded roles sign in, land on the shell with the right
 *      user chip (name + role badge + Sign out) and a rendered Dashboard, then
 *      the docs/auth/FRONTEND.md §6 affordance matrix is asserted per role:
 *        Manager   - every entity write, the workspace-assignee control and
 *                    the role menu, task Edit + Delete on every row, cards
 *                    draggable, and Dashboard cards over the WHOLE workspace.
 *        Developer - the entity writes, the task deletes, the role menu and
 *                    the assignee control are GONE (the assignee stays READ),
 *                    own tasks keep their edit affordances, only own cards are
 *                    draggable, and the Dashboard cards are scoped to them -
 *                    each compared against the API's own-scope derivation.
 *      Sign out returns to the gate.
 *   3. CLEANUP - the two probe tasks the check created are deleted.
 *
 *   BASE_URL=http://localhost:3030 API_URL=http://localhost:8100 \
 *   BEANBOSS_PW=... node e2e/auth-gate-check.js
 *
 * Exit 0 = every check passed. The seeded password comes from the environment
 * and is never written down (product instruction).
 *
 * The API half authenticates with its own cookie jar (Node fetch + the
 * Set-Cookie value), so the expectations are computed from the same service
 * the browser talks to - never hardcoded.
 *
 * Console noise: the browser logs every non-2xx fetch, so the anonymous
 * `GET /auth/me` bootstrap probe shows up as "Failed to load resource: ... 401"
 * - expected, and StrictMode doubles it in dev. Those are filtered; any OTHER
 * console error or page error fails the check.
 */
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3030";
const API = process.env.API_URL || "http://localhost:8100";
const PASSWORD = process.env.BEANBOSS_PW;

/** Browser-logged 401s from the pre-login bootstrap probe: expected. */
const EXPECTED_NOISE = /Failed to load resource: the server responded with a status of 401/;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function openPage(browser, errors) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error" && !EXPECTED_NOISE.test(m.text())) errors.push(m.text());
  });
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  return { context, page };
}

async function signIn(page, login) {
  await page.waitForSelector("#login-input", { timeout: 20000 });
  await page.fill("#login-input", login);
  await page.fill("#password-input", PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForSelector("aside", { timeout: 20000 });
  await page.waitForTimeout(1200);
}

// ---------------------------------------------------------------------------
// The API half: its own cookie jar, so every expectation is computed from the
// same service the browser talks to (the e2e.js convention - never hardcoded).
// ---------------------------------------------------------------------------

/** POST /auth/login -> the session cookie + the /auth/me answer. */
async function apiSession(login) {
  const res = await fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`API login failed for ${login}: ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() ?? [])
    .map((entry) => entry.split(";")[0])
    .join("; ");
  const me = await apiGet("/api/v1/auth/me", cookie);
  return { cookie, me };
}

async function apiGet(path, cookie) {
  const res = await fetch(`${API}${path}`, { headers: { Cookie: cookie } });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return res.json();
}

async function apiSend(method, path, body, cookie) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res;
}

/** A local YYYY-MM-DD offset from today (the service rejects a past due date). */
function localDate(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

/** The Dashboard stat tile (the same DOM contract e2e.js pins). */
const cardFor = (page, label) =>
  page.getByText(label, { exact: true }).first().locator("xpath=../..");

/** The sidebar's Views group (so "Projects" never matches "All projects"). */
const viewsNav = (page) => page.locator("aside nav > div").first();

async function gotoView(page, name) {
  await viewsNav(page).getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
  await page.waitForTimeout(500);
}

/**
 * The nesting invariant, measured (E16.1): with "Show sub-tasks" on, a
 * sub-task row is indented one step per level - AND every row at the same
 * level still puts its title at the same x.
 *
 * This is the guard for the opposite mistake: the E39.7 alignment fixes
 * standardised the cells INSIDE a row (a fixed 24px status/priority cell, a
 * fixed 50px trailing gutter), which must not flatten the hierarchy. The level
 * offset is the row's own `paddingLeft` and stays; nesting has to keep reading
 * as nesting while each level stays a straight line.
 *
 * "Show sub-tasks" is a persisted preference read through localStorage, and
 * each role gets its own browser context - so toggling it here cannot leak
 * into another run or another role.
 */
async function checkSubTaskIndentation(page, who) {
  await page.getByRole("button", { name: "Display" }).first().click();
  await page.getByRole("menuitem", { name: "Show sub-tasks" }).first().click();
  await page.waitForTimeout(600);

  const levels = await page.$$eval("li[data-task-id]", (nodes) => {
    const rows = nodes
      .map((row) => {
        const cell = row.firstElementChild;
        const pad = cell ? parseFloat(cell.style.paddingLeft || "") : NaN;
        const title = row.querySelector("h3");
        return {
          pad,
          left: title ? Math.round(title.getBoundingClientRect().left) : NaN,
        };
      })
      .filter((entry) => Number.isFinite(entry.pad) && Number.isFinite(entry.left));
    const byPad = new Map();
    for (const row of rows) {
      const lefts = byPad.get(row.pad) ?? new Set();
      lefts.add(row.left);
      byPad.set(row.pad, lefts);
    }
    return [...byPad.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([pad, lefts]) => ({ pad, lefts: [...lefts].sort((a, b) => a - b) }));
  });

  // Two properties, both required:
  //   aligned - one level, one x (the titles at a given depth form a line);
  //   stepped - consecutive levels are exactly one indent step (16px) apart,
  //             so a deeper level is never accidentally flush with a shallower
  //             one (that would be the flattening regression).
  const aligned = levels.every((level) => level.lefts.length === 1);
  const stepped = levels.every(
    (level, index) => index === 0 || level.pad - levels[index - 1].pad === 16,
  );
  check(
    `${who}: sub-task rows stay indented and each level is one line`,
    aligned && stepped,
    levels.map((level) => `pad${level.pad}->x${level.lefts.join("/")}`).join(" "),
  );
}

/**
 * BACKLOG E25's invariant, measured on the Tasks view: every top-level task
 * row's TITLE starts at the same x, so the names form one vertical line.
 *
 * This is the guard for the two alignment regressions role-gating caused -
 * a conditional trailing action gutter, and a passive status/priority glyph
 * that was 16px where the quick-edit trigger is 24px. Both are fixed-width
 * reservations precisely so a row's leading geometry cannot depend on the
 * session's role; this check fails if either ever becomes conditional again.
 *
 * Sub-task rows are indented by design (E16.1 nesting, `paddingLeft = 8 +
 * depth * 16`), so only the shallowest rows are compared - their padding is
 * read from the row itself rather than assumed.
 */
async function checkTitleAlignment(page, who) {
  const lefts = await page.$$eval("li[data-task-id]", (nodes) => {
    const parsed = nodes
      .map((row) => {
        const cell = row.firstElementChild;
        const pad = cell ? parseFloat(cell.style.paddingLeft || "") : NaN;
        const title = row.querySelector("h3");
        return {
          pad,
          left: title ? Math.round(title.getBoundingClientRect().left) : NaN,
        };
      })
      .filter((entry) => Number.isFinite(entry.pad) && Number.isFinite(entry.left));
    if (parsed.length === 0) return [];
    const shallowest = Math.min(...parsed.map((entry) => entry.pad));
    return parsed.filter((entry) => entry.pad === shallowest).map((entry) => entry.left);
  });
  const distinct = [...new Set(lefts)];
  check(
    `${who}: every task title forms one vertical line (${lefts.length} rows)`,
    lefts.length > 0 && distinct.length === 1,
    `distinct title lefts=${JSON.stringify(distinct.slice(0, 8))}`,
  );
}

/** One probe task document (wire v1.4). */
function probeTask(id, title, assigneeId, projectId, storyId, parentId = null) {
  const now = new Date().toISOString();
  return {
    id,
    title,
    description: "Created by e2e/auth-gate-check.js; deleted by its cleanup section.",
    assignee_id: assigneeId,
    project_id: projectId,
    story_id: storyId,
    parent_id: parentId,
    status: "todo",
    priority: "medium",
    due_date: localDate(5),
    depends_on: [],
    label_ids: [],
    created_at: now,
    updated_at: now,
    status_changed_at: now,
    estimated_effort_hours: 8,
  };
}

(async () => {
  if (!PASSWORD) {
    console.log("BEANBOSS_PW is not set — the signed-in checks cannot run");
    process.exit(2);
  }
  const browser = await chromium.launch();

  // --- 1. anonymous: the gate replaces the shell -----------------------------
  const anonErrors = [];
  const { context: anonCtx, page: anonPage } = await openPage(browser, anonErrors);
  await anonPage.waitForSelector("#login-input", { timeout: 20000 });
  check(
    "anonymous boot renders the LoginView",
    (await anonPage.getByRole("heading", { name: "Sign in" }).count()) === 1,
  );
  check(
    "the Login field carries the documented placeholder",
    (await anonPage.locator('#login-input[placeholder="firstname.lastname"]').count()) === 1,
  );
  check(
    "no sidebar and no false-zero workspace for a visitor",
    (await anonPage.locator("aside").count()) === 0,
  );
  check(
    "the forgot-password link is offered",
    (await anonPage.getByRole("button", { name: "Forgot password?" }).count()) === 1,
  );
  await anonPage.fill("#login-input", "bean.boss");
  await anonPage.fill("#password-input", "not-the-password");
  await anonPage.click('button[type="submit"]');
  await anonPage.waitForTimeout(1500);
  const errorText = (await anonPage.locator('[role="alert"]').first().textContent().catch(() => "")) || "";
  check(
    "a wrong password shows the server's generic string",
    errorText.includes("Invalid login or password."),
    JSON.stringify(errorText),
  );
  check("the anonymous session logs no unexpected console errors", anonErrors.length === 0,
    anonErrors.slice(0, 3).join(" | "));
  await anonCtx.close();

  // --- 2. the API half: three probe tasks + the expectations ----------------
  // Two tasks, one per assignee (the signed-in Developer's, and another
  // Developer's), so the matrix has a row on each side of the own-assignee
  // rule - plus a third chained UNDER the first, because the recorded initial
  // workspace has no sub-tasks and the indentation check would otherwise be
  // vacuous. Every expectation below is computed from the service, never
  // hardcoded.
  const stamp = Date.now().toString(36);
  const mineId = `task-e39-7-mine-${stamp}`;
  const theirsId = `task-e39-7-theirs-${stamp}`;
  const childId = `task-e39-7-child-${stamp}`;
  const probeIds = [mineId, theirsId, childId];
  /** @type {null | {cookie: string, devId: string, otherId: string,
   *                 openAll: number, openDev: number}} */
  let probe = null;
  try {
    const session = await apiSession("bean.boss");
    const members = await apiGet("/api/v1/members", session.cookie);
    const workspace = await apiGet("/api/v1/workspace", session.cookie);
    const dev = members.find((member) => member.name === "Maya Chen") ?? null;
    const other =
      members.find((member) => member.role === "developer" && member.id !== dev?.id) ?? null;
    if (dev === null || other === null) {
      throw new Error("the seeded Manager/Developer members are missing");
    }
    const project = workspace.projects[0];
    const story = workspace.stories[0];
    const first = await apiSend(
      "POST",
      "/api/v1/tasks",
      probeTask(mineId, "E39.7 probe — the Developer's task", dev.id, project.id, story.id),
      session.cookie,
    );
    if (!first.ok) throw new Error(`probe task (mine) -> ${first.status}`);
    const second = await apiSend(
      "POST",
      "/api/v1/tasks",
      probeTask(theirsId, "E39.7 probe — someone else's task", other.id, project.id, story.id),
      session.cookie,
    );
    if (!second.ok) throw new Error(`probe task (theirs) -> ${second.status}`);

    // A third task CHAINED UNDER the first: the recorded initial workspace has
    // no sub-tasks at all (19 tasks, 0 with a parent), so without this the
    // indentation check below would measure one level and pass vacuously. The
    // parent/child pair is what makes "Show sub-tasks" mean something.
    const third = await apiSend(
      "POST",
      "/api/v1/tasks",
      probeTask(
        childId,
        "E39.7 probe — a sub-task",
        dev.id,
        project.id,
        story.id,
        mineId,
      ),
      session.cookie,
    );
    if (!third.ok) throw new Error(`probe task (sub-task) -> ${third.status}`);

    // A member with NO team (D6 / flagged #1). The seed puts everybody in a
    // team, so the directory's "No team" group can only be exercised by
    // creating one - deleted again by the cleanup section.
    const noTeamId = `member-e39-7-noteam-${stamp}`;
    const nowIso = new Date().toISOString();
    const memberRes = await apiSend(
      "POST",
      "/api/v1/members",
      {
        id: noTeamId,
        name: "E39.7 Probe (no team)",
        team_ids: [],
        capacity_hours_per_day: 8,
        role: "developer",
        account_id: null,
        created_at: nowIso,
        updated_at: nowIso,
      },
      session.cookie,
    );
    if (!memberRes.ok) throw new Error(`probe member -> ${memberRes.status}`);

    // Re-read: the expectations must include the two probe tasks.
    const after = await apiGet("/api/v1/workspace", session.cookie);
    const isOpen = (task) => task.status !== "done";
    probe = {
      cookie: session.cookie,
      devId: dev.id,
      otherId: other.id,
      noTeamId,
      openAll: after.tasks.filter(isOpen).length,
      openDev: after.tasks.filter((task) => isOpen(task) && task.assignee_id === dev.id).length,
    };
    check(
      "setup: the Developer's scope is a strict subset of the workspace's",
      probe.openDev < probe.openAll,
      `openDev=${probe.openDev} openAll=${probe.openAll}`,
    );
  } catch (err) {
    check(
      "setup: the API half (probe tasks + expectations)",
      false,
      `harness: ${String(err).slice(0, 120)}`,
    );
  }

  // --- 3. both roles sign in, and the §6 matrix renders per role -------------
  // Each role runs in its own try/catch: the Chrome-for-Testing binary in this
  // environment has been reaped mid-run before (teardown throws
  // "Target page, context or browser has been closed"), and one role losing
  // its browser must not lose the other's results - the summary still prints.
  const ROLES = [
    { login: "bean.boss", name: "Bean Boss", badge: "Manager", role: "manager" },
    { login: "maya.chen", name: "Maya Chen", badge: "Developer", role: "developer" },
  ];

  /** The Manager column: every write affordance is offered, and the Dashboard
   *  is the WHOLE workspace (§10 - the Manager's cards stay byte-identical to
   *  the pre-auth behavior; the scoped branch is never reached). */
  async function checkManager(page) {
    await gotoView(page, "Projects");
    check(
      "manager: Projects offers \"New project\"",
      (await page.getByRole("button", { name: "New project" }).count()) >= 1,
    );
    check(
      "manager: a project row offers Edit and Delete",
      (await page.getByRole("button", { name: /^Edit project / }).count()) >= 1 &&
        (await page.getByRole("button", { name: /^Delete project / }).count()) >= 1,
    );

    await gotoView(page, "People");
    check(
      "manager: People offers \"New member\" and \"New team\"",
      (await page.getByRole("button", { name: "New member" }).count()) === 1 &&
        (await page.getByRole("button", { name: "New team" }).count()) >= 1,
    );
    check(
      "manager: the workspace assignee is shown AND changeable",
      (await page.getByText("Workspace assignee:").count()) === 1 &&
        (await page.getByRole("button", { name: "Change the workspace assignee" }).count()) === 1,
    );
    check(
      "manager: a member row offers the role menu",
      (await page.getByRole("button", { name: /^Change role of / }).count()) >= 1,
    );

    // §7: the directory itself renders - the rows, the role badges, the linked
    // logins (via member.accountId → /accounts) and the capacity.
    const peopleText = (await page.locator("main").textContent()) ?? "";
    check(
      "manager: the directory renders member rows with role badges",
      (await page.locator("li[data-member-id]").count()) >= 1 &&
        /Manager/.test(peopleText) &&
        /Developer/.test(peopleText),
    );
    check(
      "manager: a member row shows the linked login",
      peopleText.includes("bean.boss") && peopleText.includes("maya.chen"),
    );
    check(
      "manager: a member row shows the capacity",
      /\d+(\.\d+)?h/.test(peopleText),
    );
    // flagged #1 / D6: a member with team_ids == [] is a first-class state, so
    // the grouped directory ends with a "No team" group holding them.
    const noTeam = page.locator('section[aria-label="No team"]');
    check(
      "manager: the team-less member renders under a \"No team\" group",
      (await noTeam.count()) === 1 &&
        (await noTeam.locator(`li[data-member-id="${probe?.noTeamId}"]`).count()) === 1,
    );

    // §7: the member form - name, the Teams MULTI-select (D6), capacity, role.
    await page.getByRole("button", { name: "New member" }).click();
    await page.waitForTimeout(500);
    const formText = (await page.locator('[role="dialog"]').textContent()) ?? "";
    check(
      "manager: the member form offers Teams (multi), Capacity and Role",
      formText.includes("Teams") &&
        formText.includes("Capacity / day") &&
        formText.includes("Role"),
      formText.slice(0, 120),
    );
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.waitForTimeout(300);

    await gotoView(page, "Tasks");
    check(
      "manager: a task row offers Edit and Delete",
      (await page.getByRole("button", { name: /^Edit task: / }).count()) >= 1 &&
        (await page.getByRole("button", { name: /^Delete task: / }).count()) >= 1,
    );
    await checkTitleAlignment(page, "manager");
    await checkSubTaskIndentation(page, "manager");

    await gotoView(page, "Kanban");
    // Rendering-agnostic: every card on the board is draggable for a Manager
    // (React may render `draggable={true}` as the attribute or omit it, so the
    // assertion counts rather than pinning the literal).
    const cards = await page.locator("li[data-task-id]").count();
    const grabbable = await page.locator('li[data-task-id][draggable="true"]').count();
    check(
      `manager: every board card is draggable (${grabbable}/${cards})`,
      cards >= 1 && cards === grabbable,
      `cards=${cards} draggable="true"=${grabbable}`,
    );

    await gotoView(page, "Dashboard");
    await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
    const openCard = await cardFor(page, "Open tasks").innerText();
    check(
      `manager: Open tasks shows the workspace total (${probe?.openAll})`,
      openCard.includes(`\n${probe?.openAll}\n`),
      JSON.stringify(openCard.replace(/\n/g, " | ")),
    );
    const capacity = await cardFor(page, "Unused capacity").innerText();
    check(
      "manager: the capacity roster is the workspace's (more than one person)",
      /people/.test(capacity) && !/1 person/.test(capacity),
      JSON.stringify(capacity.replace(/\n/g, " | ")),
    );
  }

  /** The Developer column (§6 + §10): the entity writes, the task deletes, the
   *  role menu and the assignee control are GONE (the assignee stays a READ);
   *  own tasks keep their edit affordances; only own cards drag; the Dashboard
   *  cards are scoped to them and compared against the API's own-scope math. */
  async function checkDeveloper(page) {
    await gotoView(page, "Projects");
    check(
      "developer: no \"New project\" control",
      (await page.getByRole("button", { name: "New project" }).count()) === 0,
    );
    check(
      "developer: no project row Edit/Delete",
      (await page.getByRole("button", { name: /^Edit project / }).count()) === 0 &&
        (await page.getByRole("button", { name: /^Delete project / }).count()) === 0,
    );

    await gotoView(page, "Stories");
    check(
      "developer: no \"New story\" control and no story row Edit/Delete",
      (await page.getByRole("button", { name: "New story" }).count()) === 0 &&
        (await page.getByRole("button", { name: /^Edit story / }).count()) === 0 &&
        (await page.getByRole("button", { name: /^Delete story / }).count()) === 0,
    );

    await gotoView(page, "People");
    check(
      "developer: no \"New member\" / \"New team\"",
      (await page.getByRole("button", { name: "New member" }).count()) === 0 &&
        (await page.getByRole("button", { name: "New team" }).count()) === 0,
    );
    check(
      "developer: the workspace assignee is READ — shown, not changeable",
      (await page.getByText("Workspace assignee:").count()) === 1 &&
        (await page.getByRole("button", { name: "Change the workspace assignee" }).count()) === 0,
    );
    check(
      "developer: no role menu and no member row Edit/Delete",
      (await page.getByRole("button", { name: /^Change role of / }).count()) === 0 &&
        (await page.getByRole("button", { name: /^Edit member / }).count()) === 0 &&
        (await page.getByRole("button", { name: /^Delete member / }).count()) === 0,
    );
    // §6: the directory is READ for a Developer - the same content, no controls.
    const devPeopleText = (await page.locator("main").textContent()) ?? "";
    check(
      "developer: the directory is fully readable (rows, badges, logins)",
      (await page.locator("li[data-member-id]").count()) >= 1 &&
        /Manager/.test(devPeopleText) &&
        devPeopleText.includes("maya.chen"),
    );

    await gotoView(page, "Tasks");
    // The case that broke: a mix of editable (own) and read-only rows on one
    // screen, whose leading cells must still be identical.
    await checkTitleAlignment(page, "developer");
    await checkSubTaskIndentation(page, "developer");
    const mineRow = page.locator(`li[data-task-id="${mineId}"]`);
    const theirsRow = page.locator(`li[data-task-id="${theirsId}"]`);
    await mineRow.waitFor({ timeout: 15000 });
    check(
      "developer: her own task keeps Edit and hides Delete",
      (await mineRow.getByRole("button", { name: /^Edit task: / }).count()) === 1 &&
        (await mineRow.getByRole("button", { name: /^Delete task: / }).count()) === 0,
    );
    check(
      "developer: her own task keeps the status + priority menus",
      (await mineRow.getByRole("button", { name: /^Set status of / }).count()) === 1 &&
        (await mineRow.getByRole("button", { name: /^Set priority of / }).count()) === 1,
    );
    check(
      "developer: someone else's task is read-only (no Edit/Delete/menus)",
      (await theirsRow.getByRole("button", { name: /^Edit task: / }).count()) === 0 &&
        (await theirsRow.getByRole("button", { name: /^Delete task: / }).count()) === 0 &&
        (await theirsRow.getByRole("button", { name: /^Set status of / }).count()) === 0 &&
        (await theirsRow.getByRole("button", { name: /^Set priority of / }).count()) === 0,
    );

    // The acting member is the SESSION's, not the task's assignee: opening
    // someone else's task must still compose as the signed-in Developer (the
    // pre-E39.7 composer let you pick any Member as the author).
    await theirsRow.click();
    await page.waitForTimeout(800);
    const composerMine = await page.locator(`[data-comment-author="${probe?.devId}"]`).count();
    const composerTheirs = await page.locator(`[data-comment-author="${probe?.otherId}"]`).count();
    check(
      "developer: the comment composer posts as the signed-in Member",
      composerMine >= 1 && composerTheirs === 0,
      `mine=${composerMine} theirs=${composerTheirs} dev=${probe?.devId} other=${probe?.otherId}`,
    );

    await gotoView(page, "Kanban");
    const devCard = page.locator(`li[data-task-id="${mineId}"]`);
    const otherCard = page.locator(`li[data-task-id="${theirsId}"]`);
    await devCard.waitFor({ timeout: 15000 });
    const devDraggable = await devCard.getAttribute("draggable");
    const otherDraggable = await otherCard.getAttribute("draggable");
    check(
      "developer: her own board card is draggable",
      devDraggable === "true",
      `draggable=${JSON.stringify(devDraggable)}`,
    );
    check(
      "developer: someone else's board card is not",
      otherDraggable !== "true",
      `draggable=${JSON.stringify(otherDraggable)}`,
    );

    await gotoView(page, "Dashboard");
    await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
    const openCard = await cardFor(page, "Open tasks").innerText();
    check(
      `developer: Open tasks is scoped to her (${probe?.openDev}, not ${probe?.openAll})`,
      openCard.includes(`\n${probe?.openDev}\n`),
      JSON.stringify(openCard.replace(/\n/g, " | ")),
    );
    const capacity = await cardFor(page, "Unused capacity").innerText();
    check(
      "developer: the capacity roster is just her (\"1 person\")",
      capacity.includes("1 person"),
      JSON.stringify(capacity.replace(/\n/g, " | ")),
    );
  }

  for (const role of ROLES) {
    const errors = [];
    let context = null;
    try {
      ({ context } = await openPage(browser, errors));
      const page = context.pages()[0] ?? (await context.newPage());
      await signIn(page, role.login);
      const chip = (await page.locator("aside").first().textContent()) || "";
      check(`${role.login}: reaches the shell`, chip.length > 0);
      check(`${role.login}: the chip shows the display name`, chip.includes(role.name), chip.slice(0, 60));
      check(`${role.login}: the chip shows the ${role.badge} badge`, chip.includes(role.badge));
      check(`${role.login}: the chip offers Sign out`, chip.includes("Sign out"));
      check(
        `${role.login}: the Dashboard rendered (not the skeleton)`,
        (await page.getByText(/Open tasks/i).count()) >= 1,
      );
      // The §6 matrix for this role. Guarded separately: a role whose browser
      // is reaped mid-matrix still reports its shared checks above.
      if (probe !== null) {
        try {
          if (role.role === "manager") await checkManager(page);
          else await checkDeveloper(page);
        } catch (err) {
          check(
            `${role.login}: the affordance-matrix probe completed`,
            false,
            `harness: ${String(err).slice(0, 120)}`,
          );
        }
      }
      check(`${role.login}: no unexpected console errors`, errors.length === 0,
        errors.slice(0, 3).join(" | "));
      // Sign out last: it is the step that has torn the browser down before.
      try {
        await page.getByRole("button", { name: "Sign out" }).click();
        await page.waitForTimeout(1200);
        check(
          `${role.login}: sign out returns to the LoginView`,
          (await page.getByRole("heading", { name: "Sign in" }).count()) === 1,
        );
      } catch (err) {
        check(`${role.login}: sign out returns to the LoginView`, false, `harness: ${String(err).slice(0, 80)}`);
      }
    } catch (err) {
      check(`${role.login}: the role's browser session survived`, false,
        `harness: ${String(err).slice(0, 100)}`);
    } finally {
      if (context !== null) await context.close().catch(() => {});
    }
  }

  // --- 4. cleanup: the probe tasks the setup created ------------------------
  if (probe !== null) {
    for (const id of probeIds) {
      try {
        const res = await apiSend(
          "DELETE",
          `/api/v1/tasks/${encodeURIComponent(id)}`,
          undefined,
          probe.cookie,
        );
        check(
          `cleanup: probe task …${id.slice(-10)} removed`,
          res.ok || res.status === 404,
          `status ${res.status}`,
        );
      } catch (err) {
        check(`cleanup: probe task …${id.slice(-10)} removed`, false,
          `harness: ${String(err).slice(0, 80)}`);
      }
    }
    try {
      const res = await apiSend(
        "DELETE",
        `/api/v1/members/${encodeURIComponent(probe.noTeamId)}`,
        undefined,
        probe.cookie,
      );
      check("cleanup: the team-less probe member removed", res.ok || res.status === 404,
        `status ${res.status}`);
    } catch (err) {
      check("cleanup: the team-less probe member removed", false,
        `harness: ${String(err).slice(0, 80)}`);
    }
  }

  await browser.close().catch(() => {});
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
})();