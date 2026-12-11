/**
 * Restart persistence check - the persistence-layer acceptance criterion:
 * "Stop and restart the server; the workspace is unchanged."
 *
 * Precondition: the FastAPI service is running on :8100 (the caller owns that
 * lifecycle, e.g. `npm run start:api`).
 *
 * Flow: create a marker task through the API → stop the service process →
 * restart it → assert the marker survived unchanged → delete the marker.
 * Leaves the service running and the workspace as found.
 */
"use strict";

const { spawn, execSync } = require("node:child_process");
const path = require("node:path");
// E39.8: the service's routes are session-protected (backend/authz.py), so this
// harness authenticates first and every call carries the cookie. The cookie
// SURVIVES the restart this check performs - sessions live in the database,
// which is exactly what the check is proving - so one login covers both halves.
const { apiLogin, session } = require("./harness-auth");

const BASE = process.env.API_BASE_URL ?? "http://localhost:8100";
const PORT = Number(new URL(BASE).port);
const REPO_ROOT = path.join(__dirname, "..");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(method, pathname, body) {
  const cookie = session();
  const res = await fetch(BASE + pathname, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(`${method} ${pathname} -> ${res.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

async function portOpen() {
  try {
    const res = await fetch(`${BASE}/api/v1/health`, { signal: AbortSignal.timeout(500) });
    return res.ok;
  } catch {
    return false;
  }
}

function pidsOnPort() {
  // -sTCP:LISTEN restricts the match to the listening server. Without it,
  // lsof also reports our own keep-alive client sockets, and stopService()
  // would kill this very process.
  try {
    return execSync(`lsof -ti tcp:${PORT} -sTCP:LISTEN`, { encoding: "utf8" })
      .split("\n")
      .map((entry) => entry.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function stopService() {
  // SIGKILL: a graceful SIGTERM can stall on open keep-alive connections and
  // keep the port bound, so the replacement service would fail to bind.
  const pids = pidsOnPort();
  for (const pid of pids) process.kill(Number(pid), "SIGKILL");
  return pids;
}

function startService() {
  // uv run: syncs the project environment on demand, then runs the venv's
  // uvicorn. Inherit process.env (including BEANBOSS_DB, when set) so the
  // restarted service reopens the exact same database file as the original.
  const child = spawn("uv", ["run", "python", "-m", "backend.serve"], {
    cwd: REPO_ROOT,
    stdio: "ignore",
    detached: true,
  });
  child.unref();
}

(async () => {
  if (!(await portOpen())) {
    console.error(`RESTART_CHECK_FAIL: API not reachable at ${BASE}`);
    process.exit(1);
  }
  // E39.8: authenticate before any protected call (exits 2 when BEANBOSS_PW is
  // missing - the seeded password is never recorded in the repo).
  await apiLogin();

  // 1. Write a marker task through the API. Since wire v1.2 (E20) tasks
  //    require a project and a story - the marker takes the first of each
  //    (step 5 deletes it, so the workspace is left exactly as found). The
  //    assignee is OPTIONAL since wire v1.4 (D5), but the marker carries one so
  //    the field itself is part of what the restart must preserve.
  const members = await api("GET", "/api/v1/members");
  if (members.length === 0) throw new Error("workspace has no members");
  const projects = await api("GET", "/api/v1/projects");
  if (projects.length === 0) throw new Error("workspace has no projects");
  const stories = await api("GET", "/api/v1/stories");
  if (stories.length === 0) throw new Error("workspace has no stories");
  const now = new Date().toISOString();
  const marker = {
    id: "task-restart-marker",
    title: "Restart persistence marker",
    description: "",
    assignee_id: members[0].id,
    project_id: projects[0].id,
    story_id: stories[0].id,
    status: "todo",
    priority: "low",
    due_date: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
    depends_on: [],
    created_at: now,
    updated_at: now,
    status_changed_at: now,
  };
  await api("POST", "/api/v1/tasks", marker);
  console.log("RESTART_STEP: marker task created via the API");

  // 2. Stop the service process.
  const stopped = stopService();
  for (let i = 0; i < 40 && (await portOpen()); i += 1) await sleep(250);
  if (await portOpen()) {
    console.error("RESTART_CHECK_FAIL: service still running after SIGKILL");
    process.exit(1);
  }
  console.log(`RESTART_STEP: service stopped (pid ${stopped.join(", ")})`);

  // 3. Restart the service.
  startService();
  for (let i = 0; i < 80 && !(await portOpen()); i += 1) await sleep(250);
  if (!(await portOpen())) {
    console.error("RESTART_CHECK_FAIL: service did not come back");
    process.exit(1);
  }
  console.log("RESTART_STEP: service restarted");

  // 4. The workspace must be unchanged.
  const doc = await api("GET", "/api/v1/workspace");
  const found = doc.tasks.find((task) => task.id === "task-restart-marker");
  if (!found) {
    console.error("RESTART_CHECK_FAIL: marker task missing after restart");
    process.exit(1);
  }
  if (found.title !== marker.title || found.assignee_id !== marker.assignee_id) {
    console.error("RESTART_CHECK_FAIL: marker task changed after restart");
    process.exit(1);
  }
  console.log(
    `RESTART_STEP: marker intact after restart (${doc.tasks.length} tasks, ${doc.activities.length} activities)`,
  );

  // 5. Clean up so the workspace is left as found.
  await api("DELETE", "/api/v1/tasks/task-restart-marker");
  console.log("RESTART_CHECK_OK: workspace survived a full service restart");
})().catch((error) => {
  console.error("RESTART_CHECK_FAIL: " + (error && error.message ? error.message : error));
  process.exit(1);
});
