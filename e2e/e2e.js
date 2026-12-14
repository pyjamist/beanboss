/* Focused E2E for the BeanBoss app: the migration-loaded workspace state
   (the completed "Tech Enablements" backlog) plus the shipped features -
   search, past-due block, theme cycling, keyboard shortcuts, shelled
   kanban, drag-and-drop status moves, the planning views (kanban /
   timeline / graph, incl. their real-time updates), real-time
   cross-client updates (SSE), and service observability (structured JSON
   log line for a failed request). The suite is idempotent: it never
   mutates the seed itself and deletes every task it creates before
   exiting. */
const { chromium } = require("playwright");
const fs = require("fs");
// E39.8 (docs/auth/FRONTEND.md §11): the shared session helper. BASE/API come
// from here so the harness and its fetch wrapper always agree on the origin,
// and both are env-overridable (BASE_URL / API_URL) - the gate procedure
// points them at a fresh-seed API.
const {
  API,
  BASE,
  apiLogin,
  installFetchSession,
  uiLoginGate,
  uiSignIn,
} = require("./harness-auth");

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

/** The card title for the drag-and-drop check - the drag source (the task
 *  this run created; check 5 moved it to In Progress). */
function e2eDragSource(page) {
  return page
    .locator("li")
    .filter({ has: page.getByText("E2E past-date task") })
    .first()
    .getByText("E2E past-date task")
    .first();
}

(async () => {
  // E39.8: authenticate before anything else. Since E39.6 every /api/v1 route
  // needs a session (backend/authz.py's fail-closed allowlist - only the two
  // health probes and login/forgot/reset are open), so this harness's 21 API
  // calls all carry one. `installFetchSession` wraps global fetch and adds the
  // cookie to every url under API, which leaves the call sites verbatim: the
  // rebase stays a reviewable rename diff rather than 21 edited fetches. The
  // browser side signs in through the real LoginView as check #0 below.
  // Exits 2 with a clear message when BEANBOSS_PW is missing.
  await apiLogin();
  installFetchSession();

  // Standard Playwright browser resolution - no executablePath, so the run
  // works on any machine and in CI instead of one developer's cache. Headless
  // keeps the footprint low, which matters on a memory-pressured dev machine
  // where the full binary's process group can be killed mid-run ("browser has
  // been closed").
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const consoleErrors = [];
  // The anonymous boot's `GET /auth/me` probe answers 401 BY DESIGN - that 401
  // is the gate working - and the browser logs every non-2xx fetch, with
  // StrictMode doubling it in dev. Expected noise, filtered exactly as
  // e2e/auth-gate-check.js filters it; any OTHER console error still fails the
  // suite (the check at the end of this file is unchanged in intent).
  const EXPECTED_NOISE =
    /Failed to load resource: the server responded with a status of 401/;
  page.on("console", (msg) => {
    if (msg.type() === "error" && !EXPECTED_NOISE.test(msg.text())) {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => consoleErrors.push(String(err)));

  const navButton = (name) => page.locator("aside nav button").filter({ hasText: name });

  // 0. The auth gate (E39.7; FRONTEND.md §11 - "the login gate becomes check
  //    #0"): an anonymous boot renders the LoginView and replaces the shell,
  //    and a seeded account signs in. Everything below assumes a session, so
  //    this runs first and the helper performs the goto.
  await uiLoginGate(page, check);

  // 1. Workspace state on a fresh profile: the alembic migrations loaded the
  //    initial workspace into the service's database (the completed backlog
  //    plus the "Tech Enablements" roadmap, now fully done).
  await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
  // The workspace arrives from the API (migrated at service startup); wait
  // for the summary to render before asserting on its numbers.
  // E33.6 drift (2026-12-07): the "100% of all tasks done" sub lived on the
  // removed Completed card; the Unused-capacity card is the readiness signal.
  await page.getByText("Unused capacity", { exact: true }).first().waitFor({ timeout: 15000 });
  // The summary label sits inside a header row; the card is two levels up.
  const cardFor = (label) =>
    page.getByText(label, { exact: true }).first().locator("xpath=../..");
  // E33.6: the Completed card is gone - the 7-day Velocity + Unused-capacity
  // signals replace it. Expectations are computed from the API (the seed's
  // fixed November completion timestamps decide the in-window count), the
  // same pattern as the graph done-chip check below.
  const wsFresh = await (await fetch(`${API}/api/v1/workspace`)).json();
  const nowMs = Date.now();
  const DAY_MS = 86400000;
  let freshCompleted = 0;
  for (const t of wsFresh.tasks.filter((x) => x.status === "done")) {
    const ts = new Date(t.status_changed_at || t.updated_at).getTime();
    if (!Number.isNaN(ts) && ts > nowMs - 7 * DAY_MS) freshCompleted += 1;
  }
  const freshAssignees = new Set(wsFresh.tasks.map((t) => t.assignee_id).filter(Boolean));
  const freshAssigneeCount = freshAssignees.size || wsFresh.members.length;
  const freshAvailable = freshAssigneeCount * 8 * 7;
  const freshUnused = Math.max(0, freshAvailable - freshCompleted * 8);
  const freshPct = freshAvailable > 0 ? Math.round((freshUnused / freshAvailable) * 100) : 0;
  check(
    `workspace: Velocity card shows ${freshCompleted} completed in the last 7 days`,
    (await cardFor("Velocity").innerText()).includes(`\n${freshCompleted}\n`),
  );
  check(
    `workspace: Unused capacity card shows ${freshUnused}h (${freshPct}% of ${freshAvailable}h)`,
    (await cardFor("Unused capacity").innerText()).includes(`${freshUnused}h`) &&
      (await cardFor("Unused capacity").innerText()).includes(`${freshPct}% of ${freshAvailable}h`),
  );
  // The hardcoded 0 assumed a seed-only workspace; the live workspace also
  // carries runtime tasks (AGENTS.md: keep the workspace-state assertions in
  // sync). Compute the expectation from the same API snapshot the card
  // renders - dashboard-view counts tasks with status !== "done".
  const freshOpen = wsFresh.tasks.filter((t) => t.status !== "done").length;
  check(
    `workspace: Open tasks card shows ${freshOpen}`,
    (await cardFor("Open tasks").innerText()).includes(`\n${freshOpen}\n`),
  );

  // 2. Keyboard shortcut: "n" opens the task dialog, Escape closes it.
  await page.keyboard.press("n");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ timeout: 5000 }).catch(() => {});
  const openedByShortcut = await dialog.isVisible().catch(() => false);
  await page.keyboard.press("Escape");
  await page
    .waitForFunction(() => !document.querySelector('[role="dialog"]'))
    .catch(() => {});
  check("shortcut 'n' opens task dialog and Escape closes it", openedByShortcut);

  // 3. Past due dates are blocked on creation (opened with the "n" shortcut;
  //    the dashboard no longer carries a New-task button).
  await page.keyboard.press("n");
  await dialog.waitFor({ timeout: 5000 }).catch(() => {});
  await dialog.getByLabel(/Title/).fill("E2E past-date task");
  await dialog.getByLabel(/Due date/).fill(localDate(-1));
  await dialog.getByLabel(/Assignee/).selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Create task" }).click();
  const pastDateError = await dialog
    .getByText("New tasks need a due date of today or later")
    .isVisible()
    .catch(() => false);
  check("past due date blocked on creation", pastDateError);
  await dialog.getByLabel(/Due date/).fill(localDate(3));
  await dialog.getByRole("button", { name: "Create task" }).click();
  await page
    .waitForFunction(() => !document.querySelector('[role="dialog"]'))
    .catch(() => {});

  // E36.1/E36.3: the create modal has no status control, so the created
  // task is "todo" (client + server default). Poll the API briefly - the
  // dialog closes as soon as onSave returns, while the create call may still
  // be in flight.
  const fetchTask = async (title) => {
    for (let i = 0; i < 24; i++) {
      const tasks = await (await fetch(`${API}/api/v1/tasks`)).json();
      const found = tasks.find((t) => t.title === title);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  };
  const defaultTask = await fetchTask("E2E past-date task");
  check(
    "E36.3: a quick-created task defaults to 'todo' (the modal has no status control)",
    defaultTask !== null && defaultTask.status === "todo",
    defaultTask ? `status=${defaultTask.status}` : "task not created",
  );

  // E36.3: the new-task modal must expose NO status control at all - the
  // previous round-trip check is retired because there is nothing to set.
  // Open the modal, assert the Status trigger is absent, then close it.
  await page.keyboard.press("n");
  await dialog.waitFor({ timeout: 5000 }).catch(() => {});
  const statusControlCount = await dialog
    .locator('button[aria-label="Status"]')
    .count();
  await page.keyboard.press("Escape");
  await page
    .waitForFunction(() => !document.querySelector('[role="dialog"]'))
    .catch(() => {});
  check(
    "E36.3: the new-task modal exposes no status control",
    statusControlCount === 0,
    `Status buttons in modal = ${statusControlCount}`,
  );

  // 4. Tasks view: new task visible; search narrows; clear restores.
  //    The create response refreshes the store asynchronously (the mutation
  //    handler fires a full snapshot reload), so wait for the row like the
  //    other async checks instead of polling a single instant.
  await navButton("Tasks").click();
  await page.getByRole("heading", { name: "Tasks", level: 1 }).waitFor();
  check(
    "created task appears in the list",
    await page
      .getByText("E2E past-date task")
      .first()
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false),
  );
  const search = page.locator("#filter-search");
  // Search the suite's OWN fixture instead of a seed task: no live workspace
  // task title contains "kanban" (verified against /api/v1/tasks), so the old
  // assertion could only ever fail. The task created in check #10 is guaranteed
  // present. ".first()" on Clear filters keeps the click unambiguous: with a
  // filter active the toolbar ghost button renders, and a zero-match result
  // additionally renders the EmptyState's bordered button (strict-mode trap).
  await search.fill("past-date");
  await page.waitForTimeout(150);
  const matchVisible = await page
    .getByText("E2E past-date task")
    .first()
    .isVisible()
    .catch(() => false);
  const emptyStateShown =
    (await page.getByText("No tasks match the current filters").count()) > 0;
  check("search narrows to the matching task", matchVisible && !emptyStateShown);
  await page.getByRole("button", { name: "Clear filters" }).first().click();
  await page.waitForTimeout(150);
  // Seed-drift fix: the old assertion targeted the "Search across tasks"
  // hint text that the E9.2 filter-bar rework removed from the tasks view.
  // The "Showing X of Y" counter is the durable signal that the full list
  // is back (filtered == total).
  const counterText = await page
    .getByText(/Showing \d+ of \d+/)
    .first()
    .innerText()
    .catch(() => "");
  const counterMatch = counterText.match(/Showing (\d+) of (\d+)/);
  check(
    "clear filters restores the full list",
    !!counterMatch && counterMatch[1] === counterMatch[2],
    `counter="${counterText}"`,
  );

  // Seed-drift fix (2026-12-14): the live workspace no longer carries the
  // migration-era fixtures this suite was written against - project-beanboss-
  // self, story-backlog, story-ergonomics, the "Tech Enablements" story and
  // the "Design the SQLite schema" seed task are gone. Resolve real ids from
  // the API once, and create the one story the technical-task gate needs
  // (the app fires the gate for story names containing Tech/Enablement).
  // The cleanup section removes the ephemeral story and every task.
  const members = await (await fetch(`${API}/api/v1/members`)).json();
  const projects = await (await fetch(`${API}/api/v1/projects`)).json();
  const fixtureProject = projects[0];
  const storiesNow = await (await fetch(`${API}/api/v1/stories`)).json();
  let fixtureStory = storiesNow.find((s) => /tech enablements/i.test(s.name)) || null;
  let fixtureStoryCreated = false;
  if (!fixtureStory) {
    const mkStory = await fetch(`${API}/api/v1/stories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "story-e2e-tech-enablements",
        name: "E2E Tech Enablements",
        description:
          "Ephemeral story for e2e.js technical-task-gate fixtures; the cleanup section deletes it.",
        progress: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }),
    });
    if (mkStory.ok) {
      fixtureStory = { id: "story-e2e-tech-enablements", name: "E2E Tech Enablements" };
      fixtureStoryCreated = true;
    }
  }
  const fixtureStoryId = (fixtureStory || storiesNow[0]).id;

  // 4b. (a) The full task definition is readable in the context panel.
  //      E10.3 drift (STATUS §6): the row no longer carries a description
  //      snippet or inline expansion - selecting the row reveals the full
  //      definition on the panel instead. Seed-drift fix: the check used to
  //      select the migration-era "Design the SQLite schema" seed task (gone
  //      from live workspaces); it now creates its own fixture, enriches it
  //      with a deep marker via the API, and asserts the marker renders.
  const ctxTitle = "E2E context panel task";
  const ctxMarker = "E2E-FULLDEF-MARKER-7391";
  await fetch(`${API}/api/v1/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "task-e2e-context-panel",
      title: ctxTitle,
      description:
        "**Definition of done**\nProve the context panel renders the FULL definition.\n\nDeep marker paragraph: " + ctxMarker + " - only this substring proves full (not snippet) rendering.\n\n**Acceptance Criteria**\n- marker visible\n\n**Test coverage**\n- this suite",
      assignee_id: members[0].id,
      project_id: fixtureProject.id,
      story_id: fixtureStoryId,
      status: "todo",
      priority: "medium",
      due_date: localDate(3),
      depends_on: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      status_changed_at: new Date().toISOString(),
    }),
  });
  const ctxRow = page
    .locator("li")
    .filter({ has: page.getByRole("heading", { name: ctxTitle }) })
    .first();
  await ctxRow
    .waitFor({ timeout: 5000 })
    .catch(async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
      await navButton("Tasks").click();
      await page.waitForTimeout(300);
    });
  await ctxRow.click();
  let fullDefShown = false;
  try {
    await page.waitForFunction(
      (marker) => {
        const panel = document.querySelector('[aria-label="Task context"]');
        const text = panel ? panel.textContent : "";
        return !!(text && text.includes(marker));
      },
      ctxMarker,
      { timeout: 5000 },
    );
    fullDefShown =
      (await page.locator('[aria-label="Task context"] p.whitespace-pre-line').count()) > 0;
  } catch {
    // fullDefShown stays false; the check below records the failure.
  }
  check("(a) full task definition is readable in the context panel", fullDefShown);

  // 4c. (b) Technical tasks are enforced: Done is blocked (with a notice) until
  //      the test metrics are recorded, and the three sections are required.
  //      The check creates its own technical task (in the Tech Enablements
  //      story, its Test coverage still carrying the placeholder) so the
  //      assertion holds regardless of the board's done/todo state; the
  //      cleanup section deletes it. (members/stories resolve via the shared
  //      fixture block above - no duplicate fetches here.)
  const techCreate = await fetch(`${API}/api/v1/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "task-e2e-tech-gate",
      title: "E2E tech gate task",
      description:
        "Definition of done: exercise the technical-task gates.\n\nAcceptance Criteria: Done is blocked while the Test coverage carries the placeholder.\n\nTest coverage: planned suites; update this section with the exact suites, counts, and files exercised before marking Done.",
      assignee_id: members[0].id,
      project_id: fixtureProject.id,
      story_id: fixtureStoryId,
      status: "todo",
      priority: "high",
      due_date: localDate(5),
      depends_on: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      status_changed_at: new Date().toISOString(),
    }),
  });
  const techRow = page
    .locator("li")
    .filter({ has: page.getByRole("heading", { name: "E2E tech gate task" }) })
    .first();
  // The main client should learn of its own creation via the SSE channel;
  // fall back to a reload so this check stays about the gates, not realtime.
  await techRow
    .getByRole("button", { name: "Edit task: E2E tech gate task" })
    .waitFor({ timeout: 5000 })
    .catch(async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
      await navButton("Tasks").click();
      await page.waitForTimeout(300);
    });
  await techRow
    .getByRole("button", { name: "Edit task: E2E tech gate task" })
    .click();
  const techEdit = page.getByRole("dialog");
  await techEdit.waitFor({ timeout: 5000 });
  // E11.1 drift (STATUS §6): the definition page replaced the modal - Status
  // is a click-to-edit menu, so the pinned option[value=done] assertion
  // re-points to the menu item's aria-disabled. The menu portals to <body>,
  // so it is queried on the page, not scoped to the dialog.
  await techEdit.getByLabel("Status", { exact: true }).click();
  const doneItem = page.getByRole("menuitem", { name: /Done/ }).first();
  const techDoneDisabled =
    (await doneItem.getAttribute("aria-disabled").catch(() => null)) === "true";
  await page.keyboard.press("Escape"); // close the status menu (page stays open)
  const metricsNotice = await techEdit
    .getByText("Record the actual test metrics")
    .first()
    .isVisible()
    .catch(() => false);
  await techEdit.getByLabel(/Description/).fill("");
  await techEdit.getByRole("button", { name: "Save changes" }).click();
  const techSectionError = await techEdit
    .getByText(/Technical tasks need a description/)
    .first()
    .isVisible()
    .catch(() => false);
  check(
    "(b) technical task: Done blocked until metrics recorded + sections required",
    techDoneDisabled && metricsNotice && techSectionError,
  );
  await page.keyboard.press("Escape"); // close the definition page
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]')).catch(() => {});

  // 5. Status change via the edit modal (status is read-only on the card).
  //    E11.1 drift (STATUS §6): the definition page's Status control is a
  //    click-to-edit menu - selectOption re-points to a menu item click. The
  //    menu portals to <body>, so it is queried on the page.
  const row = page.locator("li", { hasText: "E2E past-date task" }).first();
  await row.getByRole("button", { name: "Edit task: E2E past-date task" }).click();
  const editDialog = page.getByRole("dialog");
  await editDialog.waitFor({ timeout: 5000 });
  await editDialog.getByLabel("Status", { exact: true }).click();
  await page.getByRole("menuitem", { name: "In Progress" }).first().click();
  await editDialog.getByRole("button", { name: "Save changes" }).click();
  await page
    .waitForFunction(() => !document.querySelector('[role="dialog"]'))
    .catch(() => {});
  // E10.2 drift (STATUS §6): the row no longer renders the status as text
  // (icon + hover tooltip only). Select the row and assert the label on the
  // context panel's Status property row instead.
  await row.click();
  await page
    .waitForFunction(
      () =>
        (document.querySelector('[aria-label="Task context"]')?.textContent ??
          "").includes("In Progress"),
      undefined,
      { timeout: 10000 },
    )
    .catch(() => {});
  const panelText = await page
    .locator('[aria-label="Task context"]')
    .innerText()
    .catch(() => "");
  check(
    "status change to In Progress via the edit modal works",
    panelText.includes("In Progress"),
  );

  // 5b. E23.2 (additive): the Blocks section - the reverse lookup of
  //     prerequisites (tasks that have the current task as a prerequisite).
  //     B depends on A, so A's context panel shows a Blocks section with
  //     B's key and A's edit page shows the BLOCKS fieldset. Both tasks are
  //     deleted by the cleanup section.
  {
    const membersB = await (await fetch(`${API}/api/v1/members`)).json();
    const nowB = new Date().toISOString();
    const mkB = (id, title, deps) =>
      fetch(`${API}/api/v1/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          title,
          description: "",
          assignee_id: membersB[0].id,
          project_id: fixtureProject.id,
          story_id: fixtureStoryId,
          status: "todo",
          priority: "medium",
          due_date: localDate(5),
          depends_on: deps,
          created_at: nowB,
          updated_at: nowB,
          status_changed_at: nowB,
        }),
      });
    const keyOfB = (id) => "BB-" + id.replace(/[^a-z0-9]/gi, "").slice(-6).toUpperCase();
    await mkB("task-e2e-blka", "E2E blocks check A", []);
    await mkB("task-e2e-blkb", "E2E blocks check B", ["task-e2e-blka"]);
    const rowB = page.locator("li", { hasText: "E2E blocks check A" }).first();
    await rowB
      .getByRole("button", { name: "Edit task: E2E blocks check A" })
      .waitFor({ timeout: 8000 })
      .catch(async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await rowB.getByRole("button", { name: "Edit task: E2E blocks check A" }).waitFor({ timeout: 8000 });
      });
    // The store must hold B before the reverse lookup is asserted: A's
    // creation triggers a resync that can complete before B commits, and a
    // stale snapshot would make A's Blocks section legitimately empty. B's
    // own row appearing in the list is the deterministic convergence signal.
    await page
      .locator("li", { hasText: "E2E blocks check B" })
      .first()
      .waitFor({ timeout: 8000 })
      .catch(async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page
          .locator("li", { hasText: "E2E blocks check B" })
          .first()
          .waitFor({ timeout: 8000 });
      });
    // (1) Context panel: selecting A shows a Blocks section with B's key.
    await rowB.click();
    // First prove the selection landed (the panel shows A's key), then wait
    // for the Blocks section - the two waits keep the failure diagnostic
    // unambiguous (selection vs. stale store).
    await page
      .waitForFunction(
        (key) =>
          (document.querySelector('[aria-label="Task context"]')?.textContent ?? "").includes(key),
        keyOfB("task-e2e-blka"),
        { timeout: 8000 },
      )
      .catch(() => {});
    await page
      .waitForFunction(
        () =>
          (document.querySelector('[aria-label="Task context"]')?.textContent ?? "")
            .includes("Blocks"),
        undefined,
        { timeout: 8000 },
      )
      .catch(() => {});
    const panelB = await page
      .locator('[aria-label="Task context"]')
      .innerText()
      .catch(() => "");
    check(
      "blocks: the context panel lists the dependent task under Blocks",
      panelB.toUpperCase().includes("BLOCKS") && panelB.includes(keyOfB("task-e2e-blkb")),
      panelB.replace(/\n/g, " | ").slice(0, 300),
    );
    // (2) Edit page: A's BLOCKS fieldset contains B's key.
    await rowB.getByRole("button", { name: "Edit task: E2E blocks check A" }).click();
    const editB = page.getByRole("dialog");
    await editB.waitFor({ timeout: 5000 });
    const blocksText = await editB
      .locator("fieldset")
      .filter({ has: page.getByText("Blocks") })
      .first()
      .innerText()
      .catch(() => "");
    check(
      "blocks: the edit page's BLOCKS fieldset lists the dependent task",
      blocksText.includes("Blocks") && blocksText.includes(keyOfB("task-e2e-blkb")),
    );
    await page.keyboard.press("Escape");
    await page
      .waitForFunction(() => !document.querySelector('[role="dialog"]'))
      .catch(() => {});
  }

  // 5c. E7.2 (additive): row keyboard navigation + right-click context menu.
  //     j/k move the E3.5 selection (the context panel follows it), a
  //     visually-hidden live region announces "key - title", and
  //     right-clicking a row opens the task context menu (Task/Status/
  //     Priority groups mirroring the hover actions). Wrap + start positions
  //     are unit-tested (list-nav) and harness-verified; e2e pins the
  //     user-visible movement, the announcement, and the menu shape.
  {
    const taskOptions = page.locator('[role="listbox"][aria-label="Tasks"] > li');
    const selectedId = (selector = '[role="listbox"][aria-label="Tasks"] li[aria-selected="true"]') =>
      page.evaluate((sel) => document.querySelector(sel)?.getAttribute("data-task-id") ?? null, selector);
    const before = await selectedId();
    const allCount = await taskOptions.count();
    const lastRowId =
      allCount > 0
        ? await taskOptions.nth(allCount - 1).getAttribute("data-task-id")
        : null;
    await page.keyboard.press("j");
    await page
      .waitForFunction(
        (prev) => {
          const sel = document.querySelector('[role="listbox"][aria-label="Tasks"] li[aria-selected="true"]');
          return sel && sel.getAttribute("data-task-id") !== prev;
        },
        before,
        { timeout: 5000 },
      )
      .catch(() => {});
    const afterJ = await selectedId();
    const liveText = await page
      .locator('div[role="status"][aria-live="polite"]')
      .first()
      .innerText()
      .catch(() => "");
    const rowTitle = afterJ
      ? await taskOptions.locator(`[data-task-id="${afterJ}"] h3`).first().innerText().catch(() => "")
      : "";
    check(
      "row keyboard: j moves the selection and the live region announces key — title",
      afterJ !== null && afterJ !== before && /^\S+ - .+/.test(liveText) && liveText.endsWith(rowTitle),
      `before=${before} after=${afterJ} live=${liveText}`,
    );
    await page.keyboard.press("k");
    await page
      .waitForFunction(
        (id) => {
          const sel = document.querySelector('[role="listbox"][aria-label="Tasks"] li[aria-selected="true"]');
          return sel && sel.getAttribute("data-task-id") === id;
        },
        before,
        { timeout: 5000 },
      )
      .catch(() => {});
    check(
      "row keyboard: k moves the selection back",
      (await selectedId()) === (before ?? lastRowId),
      `expected=${before ?? lastRowId} actual=${await selectedId()}`,
    );
    const firstRow = taskOptions.first();
    await firstRow.click({ button: "right" });
    const ctxMenu = page.getByRole("menu", { name: /Actions for/ });
    await ctxMenu.waitFor({ timeout: 5000 }).catch(() => {});
    const menuItems = ctxMenu.getByRole("menuitem");
    const countVisible = async (name) => {
      const loc = menuItems.filter({ hasText: new RegExp(`^${name}$`) });
      let n = 0;
      for (let i = 0; i < (await loc.count()); i++) {
        if (await loc.nth(i).isVisible().catch(() => false)) n++;
      }
      return n;
    };
    const hasEdit = await countVisible("Edit");
    const hasDelete = await countVisible("Delete");
    const statusCount =
      (await countVisible("Todo")) +
      (await countVisible("In Progress")) +
      (await countVisible("Paused")) +
      (await countVisible("Done"));
    const priorityCount = (await countVisible("Low")) + (await countVisible("Medium")) + (await countVisible("High"));
    check(
      "row right-click opens the context menu (Edit, Delete, 4 status, 3 priority)",
      hasEdit === 1 && hasDelete === 1 && statusCount === 4 && priorityCount === 3,
      `edit=${hasEdit} delete=${hasDelete} status=${statusCount} priority=${priorityCount}`,
    );
    await page.keyboard.press("Escape");
    check(
      "Esc closes the context menu (selection kept)",
      (await ctxMenu.count()) === 0 && (await selectedId()) !== null,
    );
  }

  // 6a. Regression: a browser whose saved theme is "light" applies it at first
  //     load (no flash of the wrong theme) WITHOUT a React hydration mismatch on
  //     <html data-theme>. The headless default resolves to dark, so the theme is
  //     pre-seeded in an isolated context to reproduce the light-at-load scenario
  //     a real returning (light-themed) browser hits.
  {
    const themeContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const themePage = await themeContext.newPage();
    const themeConsole = [];
    themePage.on("console", (msg) => themeConsole.push(msg.text()));
    themePage.on("pageerror", (err) => themeConsole.push(String(err)));
    await themePage.addInitScript(() => {
      try {
        localStorage.setItem("beanboss.theme", "light");
      } catch (e) {
        /* ignore */
      }
    });
    await themePage.goto(BASE, { waitUntil: "domcontentloaded" });
    // E39.8: a fresh browser context has its own cookie jar, so it lands on the
    // auth gate - sign in through the real LoginView before the theme
    // assertions. The theme is pre-seeded in localStorage (above), which signing
    // in does not touch, so the "light at first load, no hydration mismatch"
    // scenario this check exists for is unchanged.
    await uiSignIn(themePage);
    // "Up next" is the Dashboard's always-present section header (the Quick
    // actions widget was removed); it doubles as the "page is interactive"
    // marker.
    await themePage.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
    await themePage.waitForTimeout(400);
    const themeAttr = await themePage.evaluate(() =>
      document.documentElement.getAttribute("data-theme"),
    );
    const hydrationErrors = themeConsole.filter((t) => /hydrat/i.test(t));
    check(
      "saved light theme applies at first load with no hydration mismatch",
      themeAttr === "light" && hydrationErrors.length === 0,
      `data-theme=${themeAttr} hydration=${JSON.stringify(hydrationErrors.slice(0, 1))}`,
    );
    await themeContext.close();
  }

  // 6. Theme toggle: system -> dark -> light -> system, attribute follows.
  await navButton("Dashboard").click();
  await page.waitForTimeout(200);
  const themeButton = page.getByRole("button", { name: /^Theme:/ });
  const labelAt = async () => (await themeButton.innerText()).replace("Theme:", "").trim();
  const attribute = () => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  const labels = [await labelAt()];
  await themeButton.click();
  labels.push(await labelAt());
  const afterDark = await attribute();
  await themeButton.click();
  labels.push(await labelAt());
  const afterLight = await attribute();
  await themeButton.click();
  labels.push(await labelAt());
  const afterSystem = await attribute();
  // "System" resolves to the emulated OS preference (Playwright defaults to
  // light), so the attribute must mirror it rather than stay unset.
  const osPrefersLight = await page.evaluate(
    () => window.matchMedia("(prefers-color-scheme: light)").matches,
  );
  const expectedSystemAttr = osPrefersLight ? "light" : null;
  check(
    "theme cycles system→dark→light→system with data-theme following",
    JSON.stringify(labels) === JSON.stringify(["System", "Dark", "Light", "System"]) &&
      afterDark === null &&
      afterLight === "light" &&
      afterSystem === expectedSystemAttr,
    `labels=${labels} attrs=[${afterDark},${afterLight},${afterSystem}] osLight=${osPrefersLight}`,
  );

  // 7. Persistence: the workspace (migrated into the service's database,
  //    plus the four tasks this run created - the past-date task and the
  //    technical-gate task (check 4c) and the two blocks-check tasks
  //    (check 5b)) survives a full page reload.
  await navButton("Dashboard").click();
  await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
  // E33.6 drift (2026-12-07): the 83% string lived on the removed Completed
  // card - the persistence signal moves to the Open tasks card. Seed-drift
  // fix (2026-12-14): the hardcoded "\n4\n" assumed a seed-only workspace
  // with exactly this run's four fixtures; live workspaces carry runtime
  // tasks too. Compute the expectation from the API at check time (same
  // dynamic pattern as checks 3-5) - the assertion still proves the card
  // survives the reload and reflects live workspace state.
  const tasksNow = await (await fetch(`${API}/api/v1/tasks`)).json();
  const expectedOpen = tasksNow.filter((t) => t.status !== "done").length;
  const openCardText = await cardFor("Open tasks").innerText();
  check(
    "workspace (incl. the created tasks) persists across reload",
    openCardText.includes(`\n${expectedOpen}\n`),
    `openCard=${JSON.stringify(openCardText.replace(/\n/g, " | "))} expected=${expectedOpen}`,
  );

  // 7a. Real-time updates: a change made by ANOTHER client reaches this open
  //     client without a reload (SSE workspace_changed -> full resync), a
  //     burst of changes leaves it consistent, and a client whose channel is
  //     dropped stops updating - then resyncs automatically when EventSource
  //     reconnects.
  const rtContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const rtPage = await rtContext.newPage();
  await rtPage.goto(BASE, { waitUntil: "domcontentloaded" });
  // E39.8: this second client is a fresh context (its own cookie jar), so it
  // lands on the auth gate - sign it in too. It then carries its OWN SSE
  // channel, which is what makes it a genuine "another client" for the
  // cross-client convergence assertions below.
  await uiSignIn(rtPage);
  await rtPage.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
  await rtPage.waitForTimeout(500); // the SSE channel opens right after the load
  const rtRun = Date.now().toString(36);
  const rtMembers = await (await fetch(`${API}/api/v1/members`)).json();
  const makeRtTask = (suffix, title) =>
    fetch(`${API}/api/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: `task-e2e-rt-${rtRun}-${suffix}`,
        title,
        description: "",
        assignee_id: rtMembers[0].id,
        // Required links (wire v1.2): the realtime tasks belong to the seeded
        // project/story so the creates are valid v1.2 payloads.
        project_id: fixtureProject.id,
        story_id: fixtureStoryId,
        status: "todo",
        priority: "high",
        due_date: localDate(5),
        depends_on: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        status_changed_at: new Date().toISOString(),
      }),
    });
  // Burst: two rapid creations by the "other" client (this runner); the open
  // tab must converge to both without any reload of its own.
  const rtA = await makeRtTask("a", "E2E realtime task A");
  const rtB = await makeRtTask("b", "E2E realtime task B");
  const sawB = await rtPage
    .getByText("E2E realtime task B")
    .first()
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  const sawA = await rtPage.getByText("E2E realtime task A").first().isVisible().catch(() => false);
  // Disconnect: take the second context offline. A long-lived SSE stream
  // survives a brief loss (Playwright's emulation does not tear down
  // established sockets, nor does a short real-world network loss), but the
  // client cannot reach the server to apply changes - a further change must
  // NOT appear while the client is unreachable.
  await rtContext.setOffline(true);
  const rtC = await makeRtTask("c", "E2E realtime task C");
  await rtPage.waitForTimeout(1500); // enough time for a delivery that would have happened
  const unseenWhileDown = !(await rtPage
    .getByText("E2E realtime task C")
    .first()
    .isVisible()
    .catch(() => false));
  // Reconnect: back online, the store's "online" handler resyncs to the
  // current state (EventSource's own auto-reconnect covers a stream that was
  // truly dropped) - still no manual reload.
  await rtContext.setOffline(false);
  const seenAfterReconnect = await rtPage
    .getByText("E2E realtime task C")
    .first()
    .waitFor({ timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  check(
    "real-time: another client's burst syncs without reload; dropped channel stops updates and auto-reconnect resyncs",
    rtA.status === 201 &&
      rtB.status === 201 &&
      rtC.status === 201 &&
      sawA &&
      sawB &&
      unseenWhileDown &&
      seenAfterReconnect,
    `A=${rtA.status} B=${rtB.status} C=${rtC.status} sawA=${sawA} sawB=${sawB} unseenWhileDown=${unseenWhileDown} afterReconnect=${seenAfterReconnect}`,
  );
  await rtContext.close();

  // E38.1: cross-client convergence on the Dashboard - a task created and
  // completed by "another client" (the API here; a second window or the
  // harness looks identical to the service) must move the Open tasks card
  // and the Up next count with NO reload. STRICT by design: no reload
  // fallback and no catch-and-continue - a swallowed resync failure or an
  // out-of-order snapshot leaves this check red (the bug it pins). Expected
  // counts come from the live API (the established pattern).
  {
    const convRun = Date.now().toString(36);
    const convId = `task-e38-conv-${convRun}`;
    const convTitle = "E38 convergence task";
    const wsConv = await (await fetch(`${API}/api/v1/workspace`)).json();
    const openBefore = wsConv.tasks.filter((t) => t.status !== "done").length;
    const cardHas = async (n) =>
      (await cardFor("Open tasks").innerText()).includes(`\n${n}\n`);
    const cardEventually = async (n, timeoutMs) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await cardHas(n)) return true;
        await page.waitForTimeout(250);
      }
      return false;
    };
    // The Up next "View all N open tasks" button carries the open count
    // (it renders while more than the 3-row preview is open); the predicate
    // is the count itself - no title/ordering dependence.
    const viewAllEventually = async (n, timeoutMs) => {
      if (n <= 3) return true; // the preview carries no count — the card covers it
      return page
        .waitForFunction(
          (want) => {
            const btn = [...document.querySelectorAll("button")].find((b) =>
              /View all \d+ open tasks/.test(b.textContent ?? ""),
            );
            const match = btn ? /View all (\d+) open tasks/.exec(btn.textContent) : null;
            return match !== null && Number(match[1]) === want;
          },
          n,
          { timeout: timeoutMs },
        )
        .then(() => true)
        .catch(() => false);
    };
    // Baseline: the card already agrees with the API (the suite has been
    // converging since load - this is the proof the DOM contract holds).
    const baselineOk = await cardEventually(openBefore, 5000);
    const convMembers = await (await fetch(`${API}/api/v1/members`)).json();
    const convNow = new Date().toISOString();
    const convCreate = await fetch(`${API}/api/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: convId,
        title: convTitle,
        description: "",
        assignee_id: convMembers[0].id,
        project_id: fixtureProject.id,
        story_id: fixtureStoryId,
        status: "todo",
        priority: "high",
        due_date: localDate(5),
        depends_on: [],
        created_at: convNow,
        updated_at: convNow,
        status_changed_at: convNow,
      }),
    });
    // The card grows to openBefore+1 with no reload, and Up next follows.
    const grew = convCreate.status === 201 && (await cardEventually(openBefore + 1, 8000));
    const upNextGrew = await viewAllEventually(openBefore + 1, 8000);
    // Then complete it via the API: the card falls back and Up next follows.
    const convRow = await (await fetch(`${API}/api/v1/tasks/${convId}`)).json();
    const convPatch = await fetch(`${API}/api/v1/tasks/${convId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...convRow, status: "done", updated_at: new Date().toISOString() }),
    });
    const shrank = convPatch.status === 200 && (await cardEventually(openBefore, 8000));
    const upNextShrank = await viewAllEventually(openBefore, 8000);
    check(
      "E38.1: an API-side create+complete moves the Dashboard's Open tasks card and Up next count with no reload (strict — no fallback)",
      baselineOk &&
        convCreate.status === 201 &&
        grew &&
        upNextGrew &&
        convPatch.status === 200 &&
        shrank &&
        upNextShrank,
      `baseline=${baselineOk} create=${convCreate.status} grew=${grew} upNextGrew=${upNextGrew} patch=${convPatch.status} shrank=${shrank} upNextShrank=${upNextShrank} openBefore=${openBefore}`,
    );
  }

  // 12a. The board is shelled (D-E9, 2026-11-24): the sidebar stays visible
  //      and main's width cap is lifted, so the four columns share the full
  //      main width. With the compact card design they hold a 230px minimum
  //      (re-based from the old full-bleed 296px), all four fit at 1280px
  //      with no horizontal scroll, and card titles keep >=150px of wrap
  //      room. The card title row has the full inner card width to wrap
  //      against (measured on the title's flex row, so it reflects
  //      available room, not the length of a short title).
  await navButton("Kanban").click();
  await page.waitForTimeout(250);
  const board = await page.evaluate(() => {
    const cols = [...document.querySelectorAll('section[aria-label$=" column"]')];
    const widths = cols.map((c) => Math.round(c.getBoundingClientRect().width));
    // E19.1 (2026-12-01): the type scale shifted one body step down
    // (14px text-sm -> 13px), so the title's class is text-[13px] now.
    // The check is geometric (title wrap space) - the selector follows the
    // element's class, behavior unchanged.
    const title = document.querySelector(
      'section[aria-label$=" column"] li p.text-\\[13px\\].font-medium',
    );
    const wrapper = document.querySelector("main .overflow-x-auto");
    return {
      count: cols.length,
      minCol: widths.length ? Math.min(...widths) : 0,
      // p -> min-w-0 wrapper -> the card's inner flex row (the space the
      // title can wrap against before the priority badge takes its share).
      titleSpace: title
        ? Math.round(title.parentElement.parentElement.getBoundingClientRect().width)
        : 0,
      sidebarVisible: document.querySelectorAll("aside").length > 0,
      boardScrolls: wrapper ? wrapper.scrollWidth > wrapper.clientWidth + 1 : false,
      pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  check(
    "kanban is shelled: sidebar visible, 4 columns >=230px, all visible, no scroll, title space",
    board.count === 4 &&
      board.minCol >= 230 &&
      board.titleSpace >= 150 &&
      board.sidebarVisible &&
      !board.boardScrolls &&
      !board.pageOverflow,
    JSON.stringify(board),
  );

  // 12b. Drag and drop: dragging a card onto another column moves the task
  //      exactly as the edit modal does - status, both columns' counts, and
  //      the standard activity event - and the move survives a reload.
  //      Driven with a real Playwright drag (dragTo), so the interaction
  //      itself is covered, not just the underlying store call. Check 5
  //      moved "E2E past-date task" to In Progress via the modal, so this
  //      drag goes In Progress -> Paused.
  const ipColumn = page.locator('section[aria-label="In Progress column"]');
  const pausedColumn = page.locator('section[aria-label="Paused column"]');
  const ipCountBefore = Number(await ipColumn.locator("span.ml-auto").first().innerText());
  const pausedCountBefore = Number(await pausedColumn.locator("span.ml-auto").first().innerText());
  await e2eDragSource(page).dragTo(pausedColumn);
  await pausedColumn
    .getByText("E2E past-date task")
    .waitFor({ state: "visible", timeout: 10000 })
    .catch(() => {});
  const cardInPaused = await pausedColumn
    .getByText("E2E past-date task")
    .isVisible()
    .catch(() => false);
  // Settle-wait: the board re-renders after a drop, so a single immediate
  // read can observe a stale count node. Poll until the In Progress count
  // actually decreases (or ~3s elapse) - the assertion itself is unchanged.
  let ipCount = ipCountBefore;
  for (let i = 0; i < 20 && ipCount === ipCountBefore; i += 1) {
    await page.waitForTimeout(150);
    ipCount = Number(await ipColumn.locator("span.ml-auto").first().innerText());
  }
  const pausedCount = Number(await pausedColumn.locator("span.ml-auto").first().innerText());
  // E30.2 drift (2026-12-05): the board's dedicated "Back to dashboard"
  // button was removed with the header block (the board now sits in the
  // shared PlanningFrame); the return path is the sidebar's Dashboard nav -
  // same intent, same assertions.
  await navButton("Dashboard").click();
  await page.waitForTimeout(300);
  const dndEvent = await page
    .getByText("Task “E2E past-date task” moved to Paused")
    .first()
    .isVisible()
    .catch(() => false);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Up next" }).first().waitFor({ timeout: 15000 });
  await navButton("Kanban").click();
  await page.waitForTimeout(250);
  const cardStillInPaused = await pausedColumn
    .getByText("E2E past-date task")
    .isVisible()
    .catch(() => false);
  check(
    "drag and drop moves a card to Paused (status, counts, activity, persistence)",
    cardInPaused &&
      pausedCount === pausedCountBefore + 1 &&
      ipCount === ipCountBefore - 1 &&
      dndEvent &&
      cardStillInPaused,
    `cardInPaused=${cardInPaused} ip ${ipCountBefore}->${ipCount} paused ${pausedCountBefore}->${pausedCount} event=${dndEvent} persisted=${cardStillInPaused}`,
  );

  // E37.1: the Done column lists cards by completion date, latest on top.
  // The just-created task is in Paused; drag it into Done (statusChangedAt =
  // now, the newest completion) and assert it renders as the Done column's
  // first card.
  const doneColumn = page.locator('section[aria-label="Done column"]');
  await e2eDragSource(page).dragTo(doneColumn).catch(() => {});
  await doneColumn
    .getByText("E2E past-date task")
    .waitFor({ state: "visible", timeout: 8000 })
    .catch(() => {});
  const doneTopCardIsE2e = await doneColumn
    .locator("li")
    .first()
    .getByText("E2E past-date task")
    .count();
  check(
    "E37.1: a task just moved to Done is the top card in the Done column (latest completion first)",
    doneTopCardIsE2e === 1,
    `doneTopCardIsE2e=${doneTopCardIsE2e}`,
  );

  await navButton("Dashboard").click();
  await page.waitForTimeout(250);
  check(
    "kanban: sidebar Dashboard nav returns to the dashboard (E30.2 re-scope)",
    await page.getByRole("heading", { name: "Up next" }).first().isVisible().catch(() => false),
  );

  // 12d. Planning views (D-E9): the sidebar's Planning group exposes Kanban
  //      and Timeline (E33.1 drift, 2026-12-07: the Graph view left the group
  //      - the throughput graph is now embedded in the Dashboard between the
  //      two card rows, so its assertions navigate to the Dashboard). Here
  //      the group itself is locked, the views are asserted against the live
  //      snapshot, and their REAL-TIME behavior is covered: a task created
  //      and then completed by another client via the API must move the
  //      timeline bar and the graph's done count without any reload.
  const planningEntries = ["Kanban", "Timeline"];
  const planningVisible = (
    await Promise.all(
      planningEntries.map((label) => navButton(label).isVisible().catch(() => false))
    )
  ).every(Boolean);
  check("planning: sidebar group exposes Kanban and Timeline", planningVisible);
  // E33.1 drift: the Graph is no longer a Planning entry.
  check(
    "planning: the standalone Graph view is gone (graph moved to the Dashboard)",
    (await navButton("Graph").count()) === 0,
  );

  await navButton("Timeline").click();
  await page.waitForTimeout(400);
  const tlBars = await page.locator('div[title*="–"]').count();
  check(
    "timeline: renders bars for the seeded tasks",
    tlBars >= 19,
    `bars=${tlBars}`,
  );

  // E36.2: the per-day date header is FROZEN - it stays pinned at the
  // scroller's top while rows scroll vertically, and the corner stays fixed
  // when both axes scroll. Verified by geometry (header top before/after a
  // scroll must hold, while the first bar moves up), not by a class guess.
  const tlFrozen = await (async () => {
    const measure = () =>
      page.evaluate(() => {
        const scroller = document.querySelector("main .overflow-x-auto");
        const header = scroller?.querySelector(".sticky.top-0");
        const bar = scroller?.querySelector("[data-task-id]");
        if (!scroller || !header || !bar) return { found: false };
        const topOf = (el) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        return { found: true, headerTop: topOf(header), barTop: topOf(bar) };
      });
    const pre = await measure();
    await page.evaluate(() => {
      const scroller = document.querySelector("main .overflow-x-auto");
      if (scroller) {
        scroller.scrollTop += 300;
        scroller.scrollLeft += 700;
      }
    });
    await page.waitForTimeout(80);
    const post = await measure();
    const ok =
      pre.found &&
      post.found &&
      Math.abs(pre.headerTop) <= 1 &&
      Math.abs(post.headerTop) <= 1 &&
      post.barTop < pre.barTop - 100;
    return { ok, pre, post };
  })();
  check(
    "timeline: the date header stays pinned while rows scroll (frozen)",
    tlFrozen.ok,
    JSON.stringify(tlFrozen),
  );

  // E36.2: color-coded priority chips - all three priorities present and in
  // three distinct surface colors (low/medium/high → info/warning/danger).
  const chipBg = await page.evaluate(() => {
    const out = {};
    for (const label of ["Low", "Medium", "High"]) {
      const chip = document.querySelector(`span[title="Priority: ${label}"]`);
      out[label] = chip ? getComputedStyle(chip).backgroundColor : null;
    }
    return out;
  });
  const chipBgList = [chipBg.Low, chipBg.Medium, chipBg.High];
  check(
    "timeline: priority chips render in three distinct colors",
    chipBgList.every(Boolean) && new Set(chipBgList).size === 3,
    JSON.stringify(chipBg),
  );

  // E33.1: the throughput graph now lives on the Dashboard (between the two
  // card rows) - navigate there to assert the chart + done series.
  await navButton("Dashboard").click();
  await page.waitForTimeout(400);
  const graphSvg = page.locator('svg[aria-label="Project graph: task throughput over time"]');
  const graphRendered = await graphSvg.isVisible().catch(() => false);
  // The done chip carries the exact count - compare it against the API so
  // the check does not hard-code the run's task arithmetic.
  const wsBefore = await (await fetch(`${API}/api/v1/workspace`)).json();
  const doneBefore = wsBefore.tasks.filter((t) => t.status === "done").length;
  const graphDoneChip = await page
    .getByText(`${doneBefore} done`, { exact: true })
    .first()
    .isVisible()
    .catch(() => false);
  check(
    "graph: renders the throughput chart with the current done series",
    graphRendered && graphDoneChip,
    `svg=${graphRendered} doneChip=${graphDoneChip} doneBefore=${doneBefore}`,
  );

  // Real-time: create a task as "another client" via the API - its bar must
  // appear on the open Timeline without a reload; a status change to Done
  // must repaint that same bar's fill in place; and the Graph's done count
  // must move when the user navigates to it (still no reload).
  await navButton("Timeline").click();
  await page.waitForTimeout(300);
  const planRt = await makeRtTask("p", "E2E planning rt task");
  const barAppeared = await page
    .getByText("E2E planning rt task")
    .first()
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  // E24.3: solid bars - the fill classes live on the bar itself (the old
  // child BarFill div is gone). Assertion unchanged: todo fill before the
  // API status patch, done fill after.
  // E36.2 drift (2026-12-09): the bar's tooltip no longer carries the task
  // name (it is now the planned/actual date pair), so the bar is located by
  // its new data-task-id attribute instead of a title prefix; the fill
  // assertions are unchanged, plus the new tooltip contract (the Planned/
  // Actual pair, never the task name).
  const tasksAfterCreate = await (await fetch(`${API}/api/v1/tasks`)).json();
  const planTask = tasksAfterCreate.find((t) => t.title === "E2E planning rt task");
  const planBar = (taskId) =>
    page.evaluate(
      (id) => {
        const bar = document.querySelector(`div[data-task-id="${id}"]`);
        return bar ? { className: bar.className, title: bar.title } : null;
      },
      taskId,
    );
  const fillBefore = planTask ? await planBar(planTask.id) : null;
  const fillBeforePatch = fillBefore ? fillBefore.className : "";
  const planPatch = planTask
    ? await fetch(`${API}/api/v1/tasks/${planTask.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...planTask,
          status: "done",
          updated_at: new Date().toISOString(),
        }),
      })
    : { status: 0 };
  const fillBecameDone = planTask
    ? await page
        .waitForFunction(
          (id) => {
            const bar = document.querySelector(`div[data-task-id="${id}"]`);
            return bar?.className.includes("bg-status-done") === true;
          },
          planTask.id,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false)
    : false;
  // E36.2: post-patch, the tooltip is the planned/actual date pair - a
  // "Planned: … – … · Actual: … – …" string that never contains the name.
  const barAfterPatch = planTask ? await planBar(planTask.id) : null;
  const tooltipContract =
    barAfterPatch !== null &&
      /^Planned: .* – .* · Actual: .* – .+/.test(barAfterPatch.title) &&
      !barAfterPatch.title.includes("E2E planning rt task");
  // E33.1: navigate to the Dashboard, where the throughput graph now lives.
  await navButton("Dashboard").click();
  await page.waitForTimeout(300);
  const graphDoneAfter = await page
    .getByText(`${doneBefore + 1} done`, { exact: true })
    .first()
    .isVisible()
    .catch(() => false);
  check(
    "planning real-time: API-created task appears on the open timeline, its bar repaints on status change, the tooltip is the planned/actual date pair (no task name), and the graph's done count follows — no reload",
    planRt.status === 201 &&
      planPatch.status === 200 &&
      barAppeared &&
      fillBeforePatch.includes("status-todo") &&
      fillBecameDone &&
      tooltipContract &&
      graphDoneAfter,
    `create=${planRt.status} patch=${planPatch.status} barAppeared=${barAppeared} fillBefore=${JSON.stringify(fillBeforePatch).slice(0, 80)} fillDone=${fillBecameDone} tooltip=${JSON.stringify(barAfterPatch?.title ?? null).slice(0, 80)} graphAfter=${graphDoneAfter}`,
  );

  // 12e. Dependencies view (E22.1, D-E21; E31.1 re-base): the default
  //      "All tasks" scope renders every in-scope task (exact node count vs
  //      the API); "All Todo and In Progress tasks" renders that status pair
  //      plus the done/paused prerequisites they reference as context
  //      (exact count); the filter isolates one task's full transitive
  //      backward+forward closure (exact count, and an unrelated task must be
  //      hidden); a node click opens the context slide-over.
  await navButton("Dependencies").click();
  await page.waitForTimeout(400);
  const depSvg = page.locator('svg[aria-label="Dependency graph"]');
  const depRendered = await depSvg.isVisible().catch(() => false);
  const wsDep = await (await fetch(`${API}/api/v1/workspace`)).json();
  const depNodeCount = await page.locator("[data-dep-node]").count();
  check(
    "dependencies: the default 'All tasks' scope renders every in-scope task",
    depRendered && depNodeCount === wsDep.tasks.length,
    `svg=${depRendered} nodes=${depNodeCount} expected=${wsDep.tasks.length}`,
  );

  // "All Todo and In Progress tasks": the todo+in_progress pair, with
  // referenced done/paused prerequisites rendered as context nodes.
  const depOpen = wsDep.tasks.filter((t) => t.status === "todo");
  const depScoped = wsDep.tasks.filter(
    (t) => t.status === "todo" || t.status === "in_progress",
  );
  const depScopedIds = new Set(depScoped.map((t) => t.id));
  const depContext = new Set();
  for (const t of depScoped)
    for (const d of t.depends_on)
      if (!depScopedIds.has(d) && wsDep.tasks.some((x) => x.id === d)) depContext.add(d);
  await page.locator("#dep-filter").selectOption("open");
  await page.waitForTimeout(300);
  const depOpenCount = await page.locator("[data-dep-node]").count();
  check(
    "dependencies: 'All Todo and In Progress tasks' renders the status pair plus context prerequisites",
    depOpenCount === depScoped.length + depContext.size,
    `nodes=${depOpenCount} expected=${depScoped.length + depContext.size}`,
  );

  // Focal filter: pick an open task with a dependency, compute its exact
  // transitive closure from the API, and assert the view matches it.
  const depById = new Map(wsDep.tasks.map((t) => [t.id, t]));
  const depBack = (id) => {
    const out = new Set();
    const stack = [...(depById.get(id)?.depends_on ?? [])];
    while (stack.length) {
      const c = stack.pop();
      if (c === id || out.has(c)) continue;
      out.add(c);
      const n = depById.get(c);
      if (n) stack.push(...n.depends_on);
    }
    return out;
  };
  const depFwd = (id) => {
    const inc = new Map();
    for (const t of wsDep.tasks)
      for (const d of t.depends_on) {
        const list = inc.get(d) ?? [];
        list.push(t.id);
        inc.set(d, list);
      }
    const out = new Set();
    const stack = [id];
    while (stack.length) {
      const c = stack.pop();
      for (const n of inc.get(c) ?? []) {
        if (n === id || out.has(n)) continue;
        out.add(n);
        stack.push(n);
      }
    }
    return out;
  };
  const depFocal = depOpen.find((t) => t.depends_on.length > 0) ?? depOpen[0];
  await page.locator("#dep-filter").selectOption(depFocal.id);
  await page.waitForTimeout(300);
  const depBackSet = depBack(depFocal.id);
  const depFwdSet = depFwd(depFocal.id);
  const depFocalExpected = 1 + depBackSet.size + depFwdSet.size;
  const depFocalCount = await page.locator("[data-dep-node]").count();
  const depUnrelated = depOpen.find(
    (t) => t.id !== depFocal.id && !depBackSet.has(t.id) && !depFwdSet.has(t.id),
  );
  const depUnrelatedVisible = depUnrelated
    ? await page
        .getByRole("button", { name: depUnrelated.title })
        .first()
        .isVisible()
        .catch(() => false)
    : false;
  check(
    "dependencies: the filter isolates one task's exact backward+forward closure and hides unrelated tasks",
    depFocalCount === depFocalExpected && depUnrelatedVisible === false,
    `focal=${depFocal.id} nodes=${depFocalCount} expected=${depFocalExpected} unrelated=${depUnrelated ? depUnrelatedVisible : "n/a"}`,
  );

  // Node click opens the context slide-over (direction B).
  await page.getByRole("button", { name: depFocal.title }).first().click();
  await page.waitForTimeout(300);
  const depPanelVisible = await page
    .locator('[aria-label="Task context"]')
    .isVisible()
    .catch(() => false);
  check("dependencies: a node click opens the task context slide-over", depPanelVisible);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);

  // 12f. Mobile: the new planning views must not overflow horizontally at
  //      390px (the sidebar is the scrollable mobile header there).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const mobileNavButton = (label) =>
    page.locator("header nav button").filter({ hasText: label });
  await mobileNavButton("Timeline").click();
  await page.waitForTimeout(300);
  const tlOverflow = await page.evaluate(() => document.documentElement.scrollWidth);
  // E33.1: the Dashboard (which now embeds the throughput graph) is the
  // overflow probe that used to be the Graph view.
  await mobileNavButton("Dashboard").click();
  await page.waitForTimeout(300);
  const graphOverflow = await page.evaluate(() => document.documentElement.scrollWidth);
  await mobileNavButton("Dependencies").click();
  await page.waitForTimeout(300);
  const depOverflow = await page.evaluate(() => document.documentElement.scrollWidth);
  await page.setViewportSize({ width: 1280, height: 800 });
  check(
    "planning views: no horizontal overflow at 390px",
    tlOverflow <= 390 && graphOverflow <= 390 && depOverflow <= 390,
    `timeline=${tlOverflow} dashboard(graph)=${graphOverflow} dependencies=${depOverflow}`,
  );

  // 12c. Observability: a failed request is logged by the service as one
  //      structured JSON line (method, path, status, code) - the
  //      machine-readable error trail. Drives a real 404 at the running API
  //      and reads the line out of the service log file.
  let obsLine = null;
  let obsError = "";
  let obsStatusOk = false;
  try {
    const before = (await fs.promises.readFile(API_LOG, "utf8")).length;
    const res = await fetch(`${API}/api/v1/tasks/task-does-not-exist`);
    obsStatusOk = res.status === 404;
    // Poll for the line instead of a fixed 300ms sleep: on a freshly seeded
    // cold server the structured log line can flush later than 300ms, which
    // made this check race (observed once in the E17.2 gate). The assertion
    // is unchanged - the same line with the same fields is required; only
    // the wait became deterministic (up to ~4s).
    for (let i = 0; i < 40 && obsLine === null; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const after = await fs.promises.readFile(API_LOG, "utf8");
      for (const line of after.slice(before).split("\n")) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === "request" && parsed.path === "/api/v1/tasks/task-does-not-exist") {
            obsLine = parsed;
          }
        } catch {
          // not a JSON line (uvicorn/alembic log) - ignore
        }
      }
    }
  } catch (err) {
    obsError = String(err);
  }
  check(
    "observability: failed request logged as structured JSON (method, path, status, code)",
    obsStatusOk &&
      obsLine !== null &&
      obsLine.method === "GET" &&
      obsLine.status === 404 &&
      obsLine.code === "not_found" &&
      typeof obsLine.duration_ms === "number",
    obsError || JSON.stringify(obsLine),
  );

  // 12b. Global search page (E9.3): ⌘K opens the dedicated results view from
  //      any view, a query lists matching results, and Esc returns to the
  //      originating view. (Additive - no existing check modified.)
  await page.setViewportSize({ width: 1280, height: 800 });
  const searchNavButton = page.locator("aside nav button").filter({ hasText: "Tasks" });
  await searchNavButton.first().click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Meta+k");
  await page.waitForTimeout(300);
  const searchInput = page.locator("#search-page-input");
  check("search page: Cmd+K opens the results view", await searchInput.isVisible().catch(() => false));
  // E33.5 drift (2026-12-07): the breadcrumb is gone - the topbar leads with
  // the view title alone, so the h1 itself must read "Search".
  const topbarH1 = page.locator("header h1");
  check(
    "search page: header title shows Search",
    (await topbarH1.count()) === 1 &&
      (await topbarH1.first().innerText()) === "Search",
  );
  // Seed-drift fix: no live workspace task matches "kanban"; query the
  // suite's own fixture task instead (created in check #3, still alive here).
  await searchInput.fill("past-date");
  await page.waitForTimeout(300);
  const searchResults = await page.locator("#search-results-list button").count();
  check("search page: a query lists results", searchResults >= 1, `results=${searchResults}`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  check(
    "search page: Esc returns to the originating view",
    (await searchInput.count()) === 0 && (await page.locator("main li").count()) > 0,
  );

  // 12. Mobile: no horizontal overflow at 390px.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  check("no horizontal overflow at 390px", scrollWidth <= 390, `scrollWidth=${scrollWidth}`);
  // Restore the desktop viewport. E39.8: this section used to leave the page at
  // 390px, where the desktop sidebar is `hidden md:flex` - the first check that
  // navigates through `aside nav button` after it then waited 30s on an element
  // that could never be visible (found while building the auth/ACL harness).
  // A check that resizes restores.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(250);

  check(
    "no console or page errors",
    consoleErrors.length === 0,
    consoleErrors.slice(0, 5).join(" | "),
  );

  // 13. Cleanup: keep the suite idempotent against the shared dev database -
  //     delete every task this run created (the seed itself is never
  //     mutated), so the seed-state assertions hold on the next run.
  let cleanup = "ok";
  try {
    const createdTitles = [
      "E2E past-date task",
      "E2E context panel task",
      "E2E status roundtrip",
      "E2E realtime task A",
      "E2E realtime task B",
      "E2E realtime task C",
      "E2E tech gate task",
      "E2E planning rt task",
      "E2E blocks check A",
      "E2E blocks check B",
      "E38 convergence task",
      // E39.8: the Unassigned-flow probe (D5). It belongs to
      // e2e/auth-acl-check.js, which creates and removes it; it is listed here
      // too so a leftover from an interrupted run cannot poison the next one.
      "E39.7 unassigned probe",
    ];
    const tasks = await (await fetch(`${API}/api/v1/tasks`)).json();
    for (const t of tasks) {
      if (createdTitles.includes(t.title)) {
        const del = await fetch(`${API}/api/v1/tasks/${t.id}`, { method: "DELETE" });
        if (!del.ok) cleanup = `delete ${t.id} -> ${del.status}`;
      }
    }
    // Remove the ephemeral tech-gate story (tasks go first - a story is only
    // deletable once empty). The id is suite-owned, so a human story can
    // never be caught by this.
    if (fixtureStoryCreated || (fixtureStory && fixtureStory.id === "story-e2e-tech-enablements")) {
      const delStory = await fetch(`${API}/api/v1/stories/story-e2e-tech-enablements`, { method: "DELETE" });
      if (!delStory.ok && delStory.status !== 404) cleanup = `delete story -> ${delStory.status}`;
    }
  } catch (err) {
    cleanup = String(err);
  }
  check("cleanup restores the seed workspace for the next run", cleanup === "ok", cleanup);

  await browser.close();
  console.log(failures === 0 ? "\nALL E2E CHECKS PASSED" : `\n${failures} E2E CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error("E2E RUNNER ERROR:", err);
  process.exit(1);
});
