"""Executable tests for the relational (SQLite) schema in
src/lib/persistence/schema.sql. Run with plain:

    python3 tests/test_sqlite_schema.py

No dependencies beyond the standard library (sqlite3). Applies the DDL to an
in-memory database (autocommit, so PRAGMA foreign_keys is effective) and
verifies, one check at a time:

  * the object layout (tables, the acyclicity trigger, application indexes)
  * a full CRUD round-trip across the six entity tables + dependency edges
  * every foreign key (an orphan insert is rejected)
  * every CHECK constraint (bad enum / out-of-range / over-length / bad-date /
    missing required field are all rejected; the task assignee is the one
    nullable reference - wire v1.4, D5)
  * the acyclic dependsOn rule (2- and 3-node cycles rejected, a DAG accepted)
  * the ON DELETE semantics the app relies on (RESTRICT / SET NULL / CASCADE)

Exit code 0 = every check passes.
"""
import os
import sqlite3
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEMA = os.path.join(HERE, "..", "src", "lib", "persistence", "schema.sql")
TS = "2026-01-01T00:00:00Z"
RESULTS = []


def check(label, ok):
    RESULTS.append((label, bool(ok)))
    print(("PASS " if ok else "FAIL ") + label)


def fresh():
    # Autocommit (isolation_level=None) so PRAGMA foreign_keys is effective and
    # each setup insert is independent of the rejection checks that follow.
    conn = sqlite3.connect(":memory:", isolation_level=None)
    conn.execute("PRAGMA foreign_keys = ON")
    with open(SCHEMA, encoding="utf-8") as handle:
        conn.executescript(handle.read())
    return conn


def base(conn):
    """A valid workspace + team + member + project + story so task inserts can
    carry real links. Wire v1.4: every tenant row is workspace-scoped (the
    workspace root is the FK target), people are members (role + the optional
    account link), and the task assignee is nullable (D5) - base() assigns one
    so the CRUD/checks exercise the assigned path."""
    conn.execute("INSERT INTO workspaces VALUES (?,?,?,?,?)",
                 ("workspace-a", "WS", TS, TS, None))
    conn.execute("INSERT INTO teams VALUES (?,?,?,?,?,?)",
                 ("team-a", "Team A", "", "workspace-a", TS, TS))
    # wire v1.4: members carry workspace_id, role, account_id (nullable),
    # and capacity_hours_per_day (default 8, wire v1.3).
    conn.execute("INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                 ("member-a", "Member A", "workspace-a", "developer", None, TS, TS, 8))
    conn.execute("INSERT INTO projects VALUES (?,?,?,?,?,?,?,?)",
                 ("project-a", "P", "", "active", 50, "workspace-a", TS, TS))
    conn.execute("INSERT INTO stories VALUES (?,?,?,?,?,?,?)",
                 ("story-a", "S", "", 25, "workspace-a", TS, TS))


# Wire v1.4 task inserts: assignee_id (nullable, D5) + workspace_id (tenancy).
TASKS_SQL = (
    "INSERT INTO tasks (id,title,description,assignee_id,workspace_id,project_id,story_id,"
    "status,priority,due_date,created_at,updated_at,parent_id,status_changed_at) "
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
)

# Same row, plus the wire-v1.3 estimate (migration 0011) - used by the CHECK
# checks that need to drive the column explicitly. TASKS_SQL itself keeps
# omitting the column so the DEFAULT-8 backfill path is exercised everywhere
# else.
TASKS_SQL_EFFORT = (
    "INSERT INTO tasks (id,title,description,assignee_id,workspace_id,project_id,story_id,"
    "status,priority,due_date,created_at,updated_at,parent_id,status_changed_at,"
    "estimated_effort_hours) "
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
)

# The PRE-0013 task row shape (owner_id NOT NULL, no workspace_id) - used by
# the historical 0009/0011 migration tests, which build their own mini tables
# with the old DDL (those tests pin past migrations, not the current mirror).
TASKS_SQL_LEGACY = (
    "INSERT INTO tasks (id,title,description,owner_id,project_id,story_id,"
    "status,priority,due_date,created_at,updated_at,parent_id,status_changed_at) "
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
)


def trow(tid="task-a", assignee="member-a", project="project-a", story="story-a",
         status="todo", priority="low", due="2026-02-01", title="Task A", desc="d",
         parent=None, sca=None):
    return (tid, title, desc, assignee, "workspace-a", project, story, status,
            priority, due, TS, TS, parent, sca or TS)


def trow_legacy(tid="task-a", owner="owner-a", project="project-a", story="story-a",
                status="todo", priority="low", due="2026-02-01", title="Task A", desc="d",
                parent=None, sca=None):
    return (tid, title, desc, owner, project, story, status, priority, due, TS, TS, parent,
            sca or TS)


def expect_reject(conn, label, sql, params=()):
    # Run in its own transaction and roll back, so the connection stays
    # pristine whether the statement is (correctly) rejected or not.
    conn.execute("BEGIN")
    try:
        conn.execute(sql, params)
        conn.execute("ROLLBACK")
        check(label, False)
    except sqlite3.IntegrityError:
        conn.execute("ROLLBACK")
        check(label, True)


def names(conn, kind):
    return {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type=?", (kind,))}


# --- 1. Object layout -------------------------------------------------------
def test_layout():
    conn = fresh()
    tables = names(conn, "table")
    check("layout: all 18 tables present",
          {"teams", "members", "member_teams", "projects", "stories", "tasks",
           "task_dependencies", "activities", "labels", "task_labels", "task_comments",
           "comment_reactions", "workspaces", "accounts", "sessions",
           "password_reset_otps", "audit_events", "login_failures"} <= tables)
    check("layout: acyclicity trigger present", "task_dependencies_no_cycle" in names(conn, "trigger"))
    check(
        "layout: parent triggers present",
        {"tasks_parent_no_self", "tasks_parent_no_cycle"} <= names(conn, "trigger"),
    )
    indexes = {i for i in names(conn, "index") if i.startswith("idx_")}
    check("layout: 19 application indexes present", len(indexes) == 19)
    cols = {row[1]: row[3] for row in conn.execute("PRAGMA table_info(tasks)")}
    check("layout: tasks.status_changed_at present and NOT NULL",
          cols.get("status_changed_at") == 1)
    check("layout: tasks.project_id present and NOT NULL (wire v1.2)",
          cols.get("project_id") == 1)
    check("layout: tasks.story_id present and NOT NULL (wire v1.2)",
          cols.get("story_id") == 1)
    # wire v1.3 (migration 0011): the planning-effort columns, NOT NULL with
    # the 8h backfill default.
    task_info = {row[1]: row[4] for row in conn.execute("PRAGMA table_info(tasks)")}
    member_info = {row[1]: row[4] for row in conn.execute("PRAGMA table_info(members)")}
    check("layout: tasks.estimated_effort_hours present and NOT NULL (wire v1.3)",
          cols.get("estimated_effort_hours") == 1)
    check("layout: tasks.estimated_effort_hours defaults to 8",
          float(task_info.get("estimated_effort_hours", -1)) == 8.0)
    member_cols = {row[1]: row[3] for row in conn.execute("PRAGMA table_info(members)")}
    check("layout: members.capacity_hours_per_day present and NOT NULL (wire v1.3)",
          member_cols.get("capacity_hours_per_day") == 1)
    check("layout: members.capacity_hours_per_day defaults to 8",
          float(member_info.get("capacity_hours_per_day", -1)) == 8.0)
    # wire v1.4 (migration 0013): the assignee is the one nullable reference;
    # every tenant row is workspace-scoped; members carry the role + account.
    check("layout: tasks.assignee_id present and NULLABLE (wire v1.4, D5)",
          cols.get("assignee_id") == 0)
    check("layout: tasks.workspace_id present and NOT NULL (wire v1.4)",
          cols.get("workspace_id") == 1)
    check("layout: members.role present and NOT NULL (wire v1.4)",
          member_cols.get("role") == 1)
    check("layout: members.account_id present and nullable",
          member_cols.get("account_id") == 0)
    check("layout: member_teams junction present",
          {"member_id", "team_id"}
          == {row[1] for row in conn.execute("PRAGMA table_info(member_teams)")})
    ws_cols = {row[1]: row[3] for row in conn.execute("PRAGMA table_info(workspaces)")}
    check("layout: workspaces.assignee_member_id present and nullable (wire v1.4)",
          ws_cols.get("assignee_member_id") == 0)


# --- 2. CRUD round-trip -----------------------------------------------------
def test_crud():
    conn = fresh()
    base(conn)
    # task-a carries an explicit wire-v1.3 estimate; task-b omits the column
    # and must pick up the DEFAULT 8 (the pre-v1.3 backfill path).
    conn.execute(TASKS_SQL_EFFORT, trow("task-a") + (12,))
    conn.execute(TASKS_SQL, trow("task-b", parent="task-a"))
    conn.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-b"))
    conn.execute("INSERT INTO labels VALUES (?,?,?,?)",
                 ("label-bug", "Bug", "#f76808", "workspace-a"))
    conn.execute("INSERT INTO task_labels VALUES (?,?)", ("task-a", "label-bug"))
    conn.execute("INSERT INTO member_teams VALUES (?,?)", ("member-a", "team-a"))
    conn.execute("INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                 ("act-a", "task_created", "task", "task-a", "Task A", "Task created",
                  TS, "workspace-a"))
    check("crud: team read back",
          conn.execute("SELECT name FROM teams WHERE id='team-a'").fetchone()[0] == "Team A")
    check("crud: member read back (role + capacity)",
          conn.execute("SELECT role, capacity_hours_per_day FROM members WHERE id='member-a'")
          .fetchone() == ("developer", 8.0))
    check("crud: member team link read back (junction)",
          conn.execute("SELECT team_id FROM member_teams WHERE member_id='member-a'")
          .fetchone()[0] == "team-a")
    check("crud: project read back",
          conn.execute("SELECT status, progress FROM projects WHERE id='project-a'").fetchone() == ("active", 50))
    check("crud: story read back",
          conn.execute("SELECT progress FROM stories WHERE id='story-a'").fetchone()[0] == 25)
    check("crud: task read back",
          conn.execute("SELECT assignee_id, project_id, story_id, status FROM tasks WHERE id='task-a'").fetchone()
          == ("member-a", "project-a", "story-a", "todo"))
    check("crud: task parent_id read back",
          conn.execute("SELECT parent_id FROM tasks WHERE id='task-b'").fetchone()[0] == "task-a")
    check("crud: task estimated_effort_hours read back (explicit)",
          conn.execute("SELECT estimated_effort_hours FROM tasks WHERE id='task-a'").fetchone()[0] == 12.0)
    check("crud: task estimated_effort_hours defaults to 8 (omitted)",
          conn.execute("SELECT estimated_effort_hours FROM tasks WHERE id='task-b'").fetchone()[0] == 8.0)
    check("crud: member capacity_hours_per_day read back",
          conn.execute("SELECT capacity_hours_per_day FROM members WHERE id='member-a'").fetchone()[0] == 8.0)
    conn.execute("UPDATE tasks SET status_changed_at=? WHERE id='task-a'", ("2026-01-05T00:00:00Z",))
    check("crud: task status_changed_at read back",
          conn.execute("SELECT status_changed_at FROM tasks WHERE id='task-a'").fetchone()[0]
          == "2026-01-05T00:00:00Z")
    check("crud: task status_changed_at NOT NULL default-free insert",
          conn.execute("SELECT status_changed_at FROM tasks WHERE id='task-b'").fetchone()[0] == TS)
    check("crud: dependency read back",
          conn.execute("SELECT depends_on_id FROM task_dependencies WHERE task_id='task-a'").fetchone()[0] == "task-b")
    check("crud: label read back",
          conn.execute("SELECT name, color FROM labels WHERE id='label-bug'").fetchone() == ("Bug", "#f76808"))
    check("crud: task label link read back",
          conn.execute("SELECT label_id FROM task_labels WHERE task_id='task-a'").fetchone()[0] == "label-bug")
    check("crud: activity read back",
          conn.execute("SELECT type, entity_id FROM activities WHERE id='act-a'").fetchone() == ("task_created", "task-a"))
    conn.execute("INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                 ("comment-a", "task-a", "member-a", "Looks good", TS, TS))
    check("crud: comment read back",
          conn.execute("SELECT task_id, author_id, body FROM task_comments WHERE id='comment-a'")
          .fetchone() == ("task-a", "member-a", "Looks good"))
    conn.execute("INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                 ("reaction-a", "comment-a", "member-a", "\U0001F44D", TS))
    check("crud: reaction read back",
          conn.execute("SELECT comment_id, author_id FROM comment_reactions WHERE id='reaction-a'")
          .fetchone() == ("comment-a", "member-a"))


# --- 2b. Migration 0008: activities rebuild ----------------------------------
def test_migration_0008_activities_rebuild():
    """Run the real 0008 migration DDL against a database built from the
    PRE-0008 table definition (old enum), with one row that must survive
    the rebuild unchanged."""
    import importlib.util

    conn = sqlite3.connect(":memory:", isolation_level=None)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute(
        """CREATE TABLE activities (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL
    CHECK (type IN (
      'task_created', 'task_updated', 'task_status_changed', 'task_deleted',
      'project_created', 'project_updated', 'project_deleted',
      'story_created', 'story_updated', 'story_deleted',
      'team_created', 'team_updated', 'team_deleted',
      'owner_created', 'owner_updated', 'owner_deleted',
      'system')),
  entity_type  TEXT,
  entity_id    TEXT,
  entity_label TEXT,
  message      TEXT NOT NULL,
  timestamp    TEXT NOT NULL)"""
    )
    conn.execute("CREATE INDEX idx_activities_time ON activities (timestamp)")
    conn.execute("INSERT INTO activities VALUES (?,?,?,?,?,?,?)",
                 ("act-keep", "task_created", "task", "task-a", "Label", "Keep me", TS))
    path = os.path.join(HERE, "..", "backend", "migrations", "versions",
                        "0008_activity_commented.py")
    spec = importlib.util.spec_from_file_location("mig_0008", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    raw = conn
    mig._script = lambda sql: (raw.executescript(sql), raw.commit())
    mig.upgrade()
    check("0008: pre-migration row survives the rebuild",
          conn.execute("SELECT id, type, message FROM activities WHERE id='act-keep'")
          .fetchone() == ("act-keep", "task_created", "Keep me"))
    conn.execute("INSERT INTO activities VALUES (?,?,?,?,?,?,?)",
                 ("act-new", "task_commented", "task", "task-a", "L", "m", TS))
    check("0008: rebuilt table accepts task_commented",
          conn.execute("SELECT type FROM activities WHERE id='act-new'").fetchone()[0]
          == "task_commented")
    check("0008: rebuilt table still rejects unknown types",
          _rejects(conn, "INSERT INTO activities VALUES (?,?,?,?,?,?,?)",
                   ("act-bad", "bogus_type", "task", "task-a", "L", "m", TS)))
    check("0008: index recreated",
          "idx_activities_time" in names(conn, "index"))


def test_migration_0009_backlog_rebuild():
    """Run the real 0009 migration DDL against a database built from the
    PRE-0009 tasks definition (nullable project/story), with rows that must
    be backfilled and rows that must keep their links."""
    import importlib.util

    conn = sqlite3.connect(":memory:", isolation_level=None)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("CREATE TABLE teams (id TEXT PRIMARY KEY, name TEXT, description TEXT, created_at TEXT, updated_at TEXT)")
    conn.execute("CREATE TABLE owners (id TEXT PRIMARY KEY, name TEXT, team_id TEXT, created_at TEXT, updated_at TEXT)")
    conn.execute("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, description TEXT, status TEXT, progress INTEGER, created_at TEXT, updated_at TEXT)")
    conn.execute("CREATE TABLE stories (id TEXT PRIMARY KEY, name TEXT, description TEXT, progress INTEGER, created_at TEXT, updated_at TEXT)")
    conn.execute(
        """CREATE TABLE tasks (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_id    TEXT NOT NULL,
  project_id  TEXT,
  story_id    TEXT,
  parent_id   TEXT,
  status      TEXT NOT NULL,
  priority    TEXT NOT NULL,
  due_date    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  status_changed_at TEXT NOT NULL)"""
    )
    conn.execute("INSERT INTO projects VALUES ('project-a','P','','active',50,?,?)", (TS, TS))
    conn.execute("INSERT INTO stories VALUES ('story-a','S','',25,?,?)", (TS, TS))
    # The real child table (0001) cascades on the parent: a rebuild that
    # fires FK actions would wipe its rows, so the migration must survive
    # this table with its data intact.
    conn.execute(
        "CREATE TABLE task_dependencies ("
        "task_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, "
        "depends_on_id TEXT NOT NULL REFERENCES tasks (id) ON DELETE CASCADE, "
        "PRIMARY KEY (task_id, depends_on_id), CHECK (task_id <> depends_on_id))"
    )
    conn.execute(TASKS_SQL_LEGACY, trow_legacy("task-keep", project=None, story=None, status="done"))
    conn.execute(TASKS_SQL_LEGACY, trow_legacy("task-linked", project="project-a", story="story-a"))
    conn.execute("INSERT INTO task_dependencies VALUES ('task-linked', 'task-keep')")
    path = os.path.join(HERE, "..", "backend", "migrations", "versions",
                        "0009_backlog_required.py")
    spec = importlib.util.spec_from_file_location("mig_0009", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    raw = conn
    mig._script = lambda sql: (raw.executescript(sql), raw.commit())
    mig._raw = lambda: conn
    mig.upgrade()
    check("0009: dependency edges survive the rebuild",
          conn.execute("SELECT COUNT(*) FROM task_dependencies").fetchone()[0] == 1)
    check("0009: Backlog project created",
          conn.execute("SELECT name, status FROM projects WHERE id='project-backlog'")
          .fetchone() == ("Backlog", "active"))
    check("0009: Backlog story created",
          conn.execute("SELECT name FROM stories WHERE id='story-backlog'")
          .fetchone()[0] == "Backlog")
    check("0009: null links backfilled onto Backlog",
          conn.execute("SELECT project_id, story_id FROM tasks WHERE id='task-keep'")
          .fetchone() == ("project-backlog", "story-backlog"))
    check("0009: existing links preserved",
          conn.execute("SELECT project_id, story_id FROM tasks WHERE id='task-linked'")
          .fetchone() == ("project-a", "story-a"))
    cols = {row[1]: row[3] for row in conn.execute("PRAGMA table_info(tasks)")}
    check("0009: rebuilt columns are NOT NULL",
          cols.get("project_id") == 1 and cols.get("story_id") == 1)
    check("0009: Backlog progress recomputed from backfilled done tasks",
          conn.execute("SELECT progress FROM projects WHERE id='project-backlog'").fetchone()[0] == 100
          and conn.execute("SELECT progress FROM stories WHERE id='story-backlog'").fetchone()[0] == 100)
    check("0009: parent triggers recreated",
          {"tasks_parent_no_self", "tasks_parent_no_cycle"} <= names(conn, "trigger"))
    check("0009: task indexes recreated",
          {"idx_tasks_project", "idx_tasks_story", "idx_tasks_due"} <= names(conn, "index"))
    check("0009: Backlog project RESTRICT while tasks linked",
          _rejects(conn, "DELETE FROM projects WHERE id='project-backlog'", ()))
    conn.execute("INSERT INTO projects VALUES ('project-empty','E','','active',0,?,?)", (TS, TS))
    conn.execute("DELETE FROM projects WHERE id='project-empty'")
    check("0009: empty project still deletable", True)


def test_migration_0011_effort_capacity():
    """Run the real 0011 migration DDL against a database built from the
    PRE-0011 definitions (5-column owners, 13-column tasks). Every existing
    row must survive with the 8h default backfilled, and the new CHECKs must
    be live afterwards."""
    import importlib.util

    conn = sqlite3.connect(":memory:", isolation_level=None)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute(
        "CREATE TABLE owners (id TEXT PRIMARY KEY, name TEXT, team_id TEXT, "
        "created_at TEXT, updated_at TEXT)"
    )
    conn.execute(
        """CREATE TABLE tasks (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_id    TEXT NOT NULL,
  project_id  TEXT NOT NULL,
  story_id    TEXT NOT NULL,
  parent_id   TEXT,
  status      TEXT NOT NULL,
  priority    TEXT NOT NULL,
  due_date    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  status_changed_at TEXT NOT NULL)"""
    )
    conn.execute("INSERT INTO owners VALUES ('owner-a', 'Owner A', 'team-a', ?, ?)", (TS, TS))
    conn.execute(TASKS_SQL_LEGACY, trow_legacy("task-keep", status="done"))
    path = os.path.join(HERE, "..", "backend", "migrations", "versions",
                        "0011_estimated_effort_and_owner_capacity.py")
    spec = importlib.util.spec_from_file_location("mig_0011", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    mig._script = lambda sql: (conn.executescript(sql), conn.commit())
    mig.upgrade()
    check("0011: pre-migration owner survives, capacity backfilled to 8",
          conn.execute("SELECT name, capacity_hours_per_day FROM owners WHERE id='owner-a'")
          .fetchone() == ("Owner A", 8.0))
    check("0011: pre-migration task survives, effort backfilled to 8",
          conn.execute("SELECT title, estimated_effort_hours FROM tasks WHERE id='task-keep'")
          .fetchone()[1] == 8.0)
    check("0011: capacity CHECK rejects 0",
          _rejects(conn, "UPDATE owners SET capacity_hours_per_day=? WHERE id='owner-a'", (0,)))
    check("0011: capacity CHECK rejects 25",
          _rejects(conn, "UPDATE owners SET capacity_hours_per_day=? WHERE id='owner-a'", (25,)))
    check("0011: effort CHECK rejects 0",
          _rejects(conn, "UPDATE tasks SET estimated_effort_hours=? WHERE id='task-keep'", (0,)))
    conn.execute("UPDATE owners SET capacity_hours_per_day=? WHERE id='owner-a'", (6.5,))
    conn.execute("UPDATE tasks SET estimated_effort_hours=? WHERE id='task-keep'", (40,))
    check("0011: valid custom values stored",
          conn.execute("SELECT capacity_hours_per_day FROM owners WHERE id='owner-a'").fetchone()[0]
          == 6.5
          and conn.execute("SELECT estimated_effort_hours FROM tasks WHERE id='task-keep'")
          .fetchone()[0] == 40.0)


def _rejects(conn, sql, params):
    try:
        conn.execute(sql, params)
        return False
    except sqlite3.IntegrityError:
        return True


def test_migration_0012_auth_tenancy():
    """Run the real 0012 migration against a bare database: it is purely
    additive - the five auth/tenancy tables + indexes + the seeded workspace
    row, with every CHECK/FK rule live afterwards (docs/auth/DESIGN.md §2)."""
    import importlib.util

    conn = sqlite3.connect(":memory:", isolation_level=None)
    conn.execute("PRAGMA foreign_keys = ON")
    path = os.path.join(HERE, "..", "backend", "migrations", "versions",
                        "0012_auth_tenancy_schema.py")
    spec = importlib.util.spec_from_file_location("mig_0012", path)
    mig = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mig)
    mig._script = lambda sql: (conn.executescript(sql), conn.commit())
    mig.upgrade()
    check("0012: five auth/tenancy tables created",
          {"workspaces", "accounts", "sessions", "password_reset_otps",
           "audit_events"} <= names(conn, "table"))
    check("0012: workspace seeded",
          conn.execute("SELECT name FROM workspaces WHERE id='workspace-beanboss'")
          .fetchone() == ("BeanBoss",))
    check("0012: five application indexes created",
          {"idx_audit_timestamp", "idx_audit_entity", "idx_audit_actor",
           "idx_sessions_expires", "idx_otps_account"} <= names(conn, "index"))
    expect_reject(conn, "0012: workspace id prefix",
                  "INSERT INTO workspaces VALUES (?,?,?,?)", ("x-workspace-a", "W", TS, TS))
    conn.execute("INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                 ("account-a", "maya.chen", "Maya Chen", "hash", None, TS, TS))
    expect_reject(conn, "0012: account id prefix",
                  "INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                  ("x-account-a", "r.alvarez", "R", "h", None, TS, TS))
    expect_reject(conn, "0012: account login unique",
                  "INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                  ("account-b", "maya.chen", "M", "h", None, TS, TS))
    conn.execute("INSERT INTO password_reset_otps "
                 "(id, account_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)",
                 ("otp-a", "account-a", "h", TS, TS))
    check("0012: otp attempt/consumed default to 0",
          conn.execute("SELECT attempts, consumed FROM password_reset_otps WHERE id='otp-a'")
          .fetchone() == (0, 0))
    conn.execute("INSERT INTO sessions VALUES (?,?,?,?,?)",
                 ("sess-a", "account-a", "workspace-beanboss", TS, TS))
    conn.execute("INSERT INTO audit_events VALUES (?,?,?,?,?,?,?,?)",
                 ("audit-a", "account-a", "workspace-beanboss", "account_login",
                  None, None, None, TS))
    check("0012: session + audit rows accept valid FK links",
          conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 1
          and conn.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0] == 1)


# --- 3. Foreign keys --------------------------------------------------------
def test_foreign_keys():
    conn = fresh()
    base(conn)
    conn.execute(TASKS_SQL, trow("task-a"))  # a real task for the dependency FK checks
    # Members + tenancy (wire v1.4, migration 0013)
    expect_reject(conn, "fk: members.workspace_id -> workspaces",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-x", "M", "workspace-missing", "developer", None, TS, TS, 8))
    expect_reject(conn, "fk: members.account_id -> accounts",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-x", "M", "workspace-a", "developer", "account-missing", TS, TS, 8))
    expect_reject(conn, "fk: member_teams.member_id -> members",
                  "INSERT INTO member_teams VALUES (?,?)", ("member-missing", "team-a"))
    expect_reject(conn, "fk: member_teams.team_id -> teams",
                  "INSERT INTO member_teams VALUES (?,?)", ("member-a", "team-missing"))
    expect_reject(conn, "fk: tasks.assignee_id -> members", TASKS_SQL, trow(assignee="member-missing"))
    expect_reject(conn, "fk: tasks.workspace_id -> workspaces", TASKS_SQL,
                  ("task-x", "T", "d", "member-a", "workspace-missing", "project-a",
                   "story-a", "todo", "low", "2026-02-01", TS, TS, None, TS))
    expect_reject(conn, "fk: tasks.project_id -> projects", TASKS_SQL, trow(project="project-missing"))
    expect_reject(conn, "fk: tasks.story_id -> stories", TASKS_SQL, trow(story="story-missing"))
    expect_reject(conn, "fk: task_dependencies.task_id -> tasks",
                  "INSERT INTO task_dependencies VALUES (?,?)", ("task-missing", "task-a"))
    expect_reject(conn, "fk: task_dependencies.depends_on_id -> tasks",
                  "INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-missing"))
    conn.execute("INSERT INTO labels VALUES (?,?,?,?)",
                 ("label-bug", "Bug", "#f76808", "workspace-a"))
    expect_reject(conn, "fk: task_labels.task_id -> tasks",
                  "INSERT INTO task_labels VALUES (?,?)", ("task-missing", "label-bug"))
    expect_reject(conn, "fk: task_labels.label_id -> labels",
                  "INSERT INTO task_labels VALUES (?,?)", ("task-a", "label-missing"))
    conn.execute("INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                 ("comment-a", "task-a", "member-a", "c", TS, TS))
    expect_reject(conn, "fk: task_comments.task_id -> tasks",
                  "INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                  ("comment-x", "task-missing", "member-a", "c", TS, TS))
    expect_reject(conn, "fk: task_comments.author_id -> members",
                  "INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                  ("comment-x", "task-a", "member-missing", "c", TS, TS))
    expect_reject(conn, "fk: comment_reactions.comment_id -> task_comments",
                  "INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                  ("reaction-x", "comment-missing", "member-a", "\U0001F44D", TS))
    expect_reject(conn, "fk: comment_reactions.author_id -> members",
                  "INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                  ("reaction-x", "comment-a", "member-missing", "\U0001F44D", TS))
    # Auth + tenancy (migrations 0012 + 0013)
    conn.execute("INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                 ("account-a", "maya.chen", "Maya", "h", None, TS, TS))
    expect_reject(conn, "fk: sessions.account_id -> accounts",
                  "INSERT INTO sessions VALUES (?,?,?,?,?)",
                  ("sess-x", "account-missing", None, TS, TS))
    expect_reject(conn, "fk: sessions.active_workspace_id -> workspaces",
                  "INSERT INTO sessions VALUES (?,?,?,?,?)",
                  ("sess-x", "account-a", "workspace-missing", TS, TS))
    expect_reject(conn, "fk: password_reset_otps.account_id -> accounts",
                  "INSERT INTO password_reset_otps "
                  "(id, account_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)",
                  ("otp-x", "account-missing", "h", TS, TS))
    expect_reject(conn, "fk: audit_events.actor_id -> accounts",
                  "INSERT INTO audit_events VALUES (?,?,?,?,?,?,?,?)",
                  ("audit-x", "account-missing", None, "account_login", None, None, None, TS))
    expect_reject(conn, "fk: audit_events.workspace_id -> workspaces",
                  "INSERT INTO audit_events VALUES (?,?,?,?,?,?,?,?)",
                  ("audit-x", None, "workspace-missing", "account_login", None, None, None, TS))
    expect_reject(conn, "fk: workspaces.assignee_member_id -> members",
                  "INSERT INTO workspaces VALUES (?,?,?,?,?)",
                  ("workspace-x", "W", TS, TS, "member-missing"))


# --- 4. CHECK constraints ---------------------------------------------------
def test_checks():
    conn = fresh()
    base(conn)
    expect_reject(conn, "check: teams.name not empty",
                  "INSERT INTO teams VALUES (?,?,?,?,?,?)", ("team-x", "", "", "workspace-a", TS, TS))
    expect_reject(conn, "check: teams.name <= 80",
                  "INSERT INTO teams VALUES (?,?,?,?,?,?)", ("team-x", "N" * 81, "", "workspace-a", TS, TS))
    expect_reject(conn, "check: teams.id prefix",
                  "INSERT INTO teams VALUES (?,?,?,?,?,?)", ("x-team-a", "Team", "", "workspace-a", TS, TS))
    expect_reject(conn, "check: projects.status enum",
                  "INSERT INTO projects VALUES (?,?,?,?,?,?,?,?)", ("project-x", "P", "", "done", 50, "workspace-a", TS, TS))
    expect_reject(conn, "check: projects.progress <= 100",
                  "INSERT INTO projects VALUES (?,?,?,?,?,?,?,?)", ("project-x", "P", "", "active", 101, "workspace-a", TS, TS))
    expect_reject(conn, "check: projects.progress >= 0",
                  "INSERT INTO projects VALUES (?,?,?,?,?,?,?,?)", ("project-x", "P", "", "active", -1, "workspace-a", TS, TS))
    expect_reject(conn, "check: stories.progress <= 100",
                  "INSERT INTO stories VALUES (?,?,?,?,?,?,?)", ("story-x", "S", "", 101, "workspace-a", TS, TS))
    # wire v1.4 (D5): the assignee is OPTIONAL - null (Unassigned) is valid;
    # project/story stay required.
    conn.execute(TASKS_SQL, trow("task-unassigned", assignee=None))
    check("check: tasks.assignee_id NULL accepted (Unassigned, wire v1.4)",
          conn.execute("SELECT assignee_id FROM tasks WHERE id='task-unassigned'").fetchone()[0] is None)
    expect_reject(conn, "check: tasks.project_id required (NOT NULL)", TASKS_SQL, trow(project=None))
    expect_reject(conn, "check: tasks.story_id required (NOT NULL)", TASKS_SQL, trow(story=None))
    expect_reject(conn, "check: tasks.status enum", TASKS_SQL, trow(status="bogus"))
    expect_reject(conn, "check: tasks.priority enum", TASKS_SQL, trow(priority="urgent"))
    expect_reject(conn, "check: tasks.title not empty", TASKS_SQL, trow(title=""))
    expect_reject(conn, "check: tasks.title <= 120", TASKS_SQL, trow(title="T" * 121))
    expect_reject(conn, "check: tasks.description <= 2000", TASKS_SQL, trow(desc="x" * 2001))
    expect_reject(conn, "check: tasks.due_date shape", TASKS_SQL, trow(due="2026-1-1"))
    expect_reject(conn, "check: tasks.due_date valid date", TASKS_SQL, trow(due="2026-13-99"))
    # wire v1.3 (migration 0011): the planning-effort CHECKs (on members now).
    expect_reject(conn, "check: members.capacity > 0",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-c0", "M", "workspace-a", "developer", None, TS, TS, 0))
    expect_reject(conn, "check: members.capacity <= 24",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-c25", "M", "workspace-a", "developer", None, TS, TS, 25))
    conn.execute("INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                 ("member-c24", "M", "workspace-a", "developer", None, TS, TS, 24))
    check("check: members.capacity boundary 24 accepted",
          conn.execute("SELECT capacity_hours_per_day FROM members WHERE id='member-c24'").fetchone()[0] == 24.0)
    # wire v1.4 (migration 0013): the member role enum + id prefix + the
    # required workspace scope.
    expect_reject(conn, "check: members.role enum",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-x", "M", "workspace-a", "owner", None, TS, TS, 8))
    expect_reject(conn, "check: members.id prefix",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("x-member-a", "M", "workspace-a", "developer", None, TS, TS, 8))
    expect_reject(conn, "check: members.workspace_id required (NOT NULL)",
                  "INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-x", "M", None, "developer", None, TS, TS, 8))
    expect_reject(conn, "check: tasks.estimated_effort_hours > 0",
                  TASKS_SQL_EFFORT, trow("task-e0") + (0,))
    expect_reject(conn, "check: tasks.estimated_effort_hours negative",
                  TASKS_SQL_EFFORT, trow("task-eneg") + (-4,))
    conn.execute(TASKS_SQL, trow("task-a"))
    conn.execute(TASKS_SQL, trow("task-b"))
    expect_reject(conn, "check: no self-dependency",
                  "INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-a"))
    expect_reject(conn, "check: no self-parent (insert)", TASKS_SQL, trow("task-self", parent="task-self"))
    expect_reject(conn, "check: no self-parent (update)",
                  "UPDATE tasks SET parent_id=? WHERE id=?", ("task-a", "task-a"))
    conn.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-b"))
    expect_reject(conn, "check: no duplicate dependency edge",
                  "INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-b"))
    # Activities: the member_* vocabulary (the owner_* values are deprecated -
    # wire v1.4 / migration 0013 rewrote them); workspace_id is a plain column.
    expect_reject(conn, "check: activities.type enum",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "bogus", "task", "task-a", "L", "m", TS, "workspace-a"))
    expect_reject(conn, "check: activities.type rejects the deprecated owner_* vocabulary",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "owner_created", "member", "member-a", "L", "m", TS, "workspace-a"))
    expect_reject(conn, "check: activities.entity_type enum",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "system", "bogus", "task-a", "L", "m", TS, "workspace-a"))
    expect_reject(conn, "check: activities.entity_type rejects the deprecated owner value",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "system", "owner", "task-a", "L", "m", TS, "workspace-a"))
    expect_reject(conn, "check: activities.message not empty",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "system", "task", "task-a", "L", "", TS, "workspace-a"))
    expect_reject(conn, "check: activities.message <= 300",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "system", "task", "task-a", "L", "m" * 301, TS, "workspace-a"))
    expect_reject(conn, "check: activities.entity_label <= 120",
                  "INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                  ("act-x", "system", "task", "task-a", "L" * 121, "m", TS, "workspace-a"))
    conn.execute("INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                 ("act-commented", "task_commented", "task", "task-a", "L", "m", TS, "workspace-a"))
    check("check: activities.type accepts task_commented",
          conn.execute("SELECT type FROM activities WHERE id='act-commented'").fetchone()[0] == "task_commented")
    conn.execute("INSERT INTO activities VALUES (?,?,?,?,?,?,?,?)",
                 ("act-member", "member_created", "member", "member-a", "Member A", "m", TS, "workspace-a"))
    check("check: activities.type accepts member_created",
          conn.execute("SELECT type FROM activities WHERE id='act-member'").fetchone()[0] == "member_created")
    # Labels (wire v1.1)
    expect_reject(conn, "check: labels.id prefix",
                  "INSERT INTO labels VALUES (?,?,?,?)", ("x-label-a", "Bug", "#f76808", "workspace-a"))
    expect_reject(conn, "check: labels.name not empty",
                  "INSERT INTO labels VALUES (?,?,?,?)", ("label-x", "", "#f76808", "workspace-a"))
    expect_reject(conn, "check: labels.name <= 24",
                  "INSERT INTO labels VALUES (?,?,?,?)", ("label-x", "N" * 25, "#f76808", "workspace-a"))
    expect_reject(conn, "check: labels.color hex pattern",
                  "INSERT INTO labels VALUES (?,?,?,?)", ("label-x", "Bug", "#GGGGGG", "workspace-a"))
    conn.execute("INSERT INTO labels VALUES (?,?,?,?)", ("label-bug", "Bug", "#f76808", "workspace-a"))
    expect_reject(conn, "check: labels.name unique case-insensitive",
                  "INSERT INTO labels VALUES (?,?,?,?)", ("label-bug2", "bug", "#0068c1", "workspace-a"))
    # Comments + reactions (wire v1.1; the reaction's person is author_id, v1.4)
    conn.execute("INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                 ("comment-a", "task-a", "member-a", "c", TS, TS))
    expect_reject(conn, "check: task_comments.id prefix",
                  "INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                  ("x-comment-a", "task-a", "member-a", "c", TS, TS))
    expect_reject(conn, "check: task_comments.body not empty",
                  "INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                  ("comment-x", "task-a", "member-a", "", TS, TS))
    expect_reject(conn, "check: task_comments.body <= 2000",
                  "INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                  ("comment-x", "task-a", "member-a", "x" * 2001, TS, TS))
    conn.execute("INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                 ("reaction-a", "comment-a", "member-a", "\U0001F44D", TS))
    expect_reject(conn, "check: comment_reactions.id prefix",
                  "INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                  ("x-reaction-a", "comment-a", "member-a", "\U0001F44D", TS))
    expect_reject(conn, "check: one reaction per (comment, author, emoji)",
                  "INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                  ("reaction-b", "comment-a", "member-a", "\U0001F44D", TS))
    # Auth + tenancy (migrations 0012 + 0013)
    expect_reject(conn, "check: workspaces.id prefix",
                  "INSERT INTO workspaces VALUES (?,?,?,?,?)", ("x-workspace-a", "W", TS, TS, None))
    expect_reject(conn, "check: workspaces.name not empty",
                  "INSERT INTO workspaces VALUES (?,?,?,?,?)", ("workspace-x", "", TS, TS, None))
    expect_reject(conn, "check: workspaces.name <= 80",
                  "INSERT INTO workspaces VALUES (?,?,?,?,?)", ("workspace-x", "N" * 81, TS, TS, None))
    expect_reject(conn, "check: accounts.id prefix",
                  "INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                  ("x-account-a", "a.b", "A", "h", None, TS, TS))
    expect_reject(conn, "check: accounts.display_name <= 80",
                  "INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                  ("account-x", "a.b", "N" * 81, "h", None, TS, TS))
    expect_reject(conn, "check: audit_events.id prefix",
                  "INSERT INTO audit_events VALUES (?,?,?,?,?,?,?,?)",
                  ("x-audit-a", None, None, "a", None, None, None, TS))
    conn.execute("INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                 ("account-a", "maya.chen", "Maya", "h", None, TS, TS))
    expect_reject(conn, "check: password_reset_otps.id prefix",
                  "INSERT INTO password_reset_otps "
                  "(id, account_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)",
                  ("x-otp-a", "account-a", "h", TS, TS))


# --- 5. Acyclic dependsOn ---------------------------------------------------
def test_acyclic():
    conn = fresh()
    base(conn)
    for tid in ("task-a", "task-b", "task-c", "task-d"):
        conn.execute(TASKS_SQL, trow(tid))
    conn.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-b"))
    conn.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-b", "task-c"))
    expect_reject(conn, "acyclic: 3-node cycle rejected",
                  "INSERT INTO task_dependencies VALUES (?,?)", ("task-c", "task-a"))
    conn.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-d", "task-a"))
    expect_reject(conn, "acyclic: 2-node cycle rejected",
                  "INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-d"))
    conn.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-d", "task-c"))
    check("acyclic: DAG accepted", True)


# --- 6. ON DELETE semantics (mirror the app) --------------------------------
def test_on_delete():
    conn = fresh()
    base(conn)
    conn.execute(TASKS_SQL, trow("task-a"))
    expect_reject(conn, "on delete: project RESTRICT while tasks linked (wire v1.2)",
                  "DELETE FROM projects WHERE id='project-a'")
    expect_reject(conn, "on delete: story RESTRICT while tasks linked (wire v1.2)",
                  "DELETE FROM stories WHERE id='story-a'")
    # wire v1.4: the assignee is nullable - deleting a member UNASSIGNS their
    # tasks (SET NULL; the rows survive - Unassigned is a first-class state)
    # and cascades the junction links.
    conn.execute("INSERT INTO member_teams VALUES (?,?)", ("member-a", "team-a"))
    conn.execute("DELETE FROM members WHERE id='member-a'")
    check("on delete: member -> tasks.assignee_id SET NULL",
          conn.execute("SELECT assignee_id FROM tasks WHERE id='task-a'").fetchone()[0] is None)
    check("on delete: member -> member_teams CASCADE",
          conn.execute("SELECT COUNT(*) FROM member_teams").fetchone()[0] == 0)
    # wire v1.4 / flagged interpretation #2: deleting a team CASCADES its
    # memberships - the members survive (they just lose the team link). This
    # replaces the old blocking guard.
    conn.execute("INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                 ("member-b", "Member B", "workspace-a", "developer", None, TS, TS, 8))
    conn.execute("INSERT INTO member_teams VALUES (?,?)", ("member-b", "team-a"))
    conn.execute("DELETE FROM teams WHERE id='team-a'")
    check("on delete: team -> member_teams CASCADE (members survive)",
          conn.execute("SELECT COUNT(*) FROM member_teams").fetchone()[0] == 0
          and conn.execute("SELECT COUNT(*) FROM members WHERE id='member-b'").fetchone()[0] == 1)
    conn2 = fresh()
    base(conn2)
    conn2.execute(TASKS_SQL, trow("task-a"))
    conn2.execute(TASKS_SQL, trow("task-b"))
    conn2.execute("INSERT INTO task_dependencies VALUES (?,?)", ("task-a", "task-b"))
    conn2.execute("DELETE FROM tasks WHERE id='task-b'")
    check("on delete: task -> dependency edges CASCADE",
          conn2.execute("SELECT count(*) FROM task_dependencies").fetchone()[0] == 0)
    conn3 = fresh()
    base(conn3)
    conn3.execute(TASKS_SQL, trow("task-a"))
    conn3.execute("INSERT INTO labels VALUES (?,?,?,?)", ("label-bug", "Bug", "#f76808", "workspace-a"))
    conn3.execute("INSERT INTO task_labels VALUES (?,?)", ("task-a", "label-bug"))
    conn3.execute("DELETE FROM labels WHERE id='label-bug'")
    check("on delete: label -> task_links CASCADE",
          conn3.execute("SELECT count(*) FROM task_labels").fetchone()[0] == 0)
    conn3.execute("INSERT INTO labels VALUES (?,?,?,?)", ("label-bug", "Bug", "#f76808", "workspace-a"))
    conn3.execute("INSERT INTO task_labels VALUES (?,?)", ("task-a", "label-bug"))
    conn3.execute("DELETE FROM tasks WHERE id='task-a'")
    check("on delete: task -> label links CASCADE",
          conn3.execute("SELECT count(*) FROM task_labels").fetchone()[0] == 0)
    conn4 = fresh()
    base(conn4)
    conn4.execute(TASKS_SQL, trow("task-a"))
    conn4.execute("INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-b", "Member B", "workspace-a", "developer", None, TS, TS, 8))
    conn4.execute("INSERT INTO task_comments VALUES (?,?,?,?,?,?)",
                  ("comment-a", "task-a", "member-b", "c", TS, TS))
    conn4.execute("INSERT INTO comment_reactions VALUES (?,?,?,?,?)",
                  ("reaction-a", "comment-a", "member-b", "\U0001F44D", TS))
    conn4.execute("DELETE FROM members WHERE id='member-b'")
    check("on delete: member -> comment.author_id SET NULL",
          conn4.execute("SELECT author_id FROM task_comments WHERE id='comment-a'").fetchone()[0] is None)
    check("on delete: member -> reactions CASCADE",
          conn4.execute("SELECT count(*) FROM comment_reactions").fetchone()[0] == 0)
    conn4.execute("DELETE FROM tasks WHERE id='task-a'")
    check("on delete: task -> comments CASCADE",
          conn4.execute("SELECT count(*) FROM task_comments").fetchone()[0] == 0)
    # Auth + tenancy (migrations 0012 + 0013): account/workspace deletion semantics
    conn5 = fresh()
    base(conn5)
    conn5.execute("INSERT INTO workspaces VALUES (?,?,?,?,?)",
                  ("workspace-beanboss", "BeanBoss", TS, TS, None))
    conn5.execute("INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                  ("account-a", "maya.chen", "Maya", "h", None, TS, TS))
    conn5.execute("INSERT INTO accounts VALUES (?,?,?,?,?,?,?)",
                  ("account-b", "bean.boss", "Bean", "h", None, TS, TS))
    conn5.execute("INSERT INTO sessions VALUES (?,?,?,?,?)",
                  ("sess-a", "account-a", "workspace-beanboss", TS, TS))
    conn5.execute("INSERT INTO sessions VALUES (?,?,?,?,?)",
                  ("sess-b", "account-b", "workspace-beanboss", TS, TS))
    conn5.execute("INSERT INTO password_reset_otps "
                  "(id, account_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)",
                  ("otp-a", "account-a", "h", TS, TS))
    conn5.execute("INSERT INTO audit_events VALUES (?,?,?,?,?,?,?,?)",
                  ("audit-a", "account-a", "workspace-beanboss", "account_login",
                   None, None, None, TS))
    conn5.execute("INSERT INTO members VALUES (?,?,?,?,?,?,?,?)",
                  ("member-c", "Member C", "workspace-beanboss", "developer", "account-a", TS, TS, 8))
    conn5.execute("DELETE FROM accounts WHERE id='account-a'")
    check("on delete: account -> sessions CASCADE",
          conn5.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 1)
    check("on delete: account -> otps CASCADE",
          conn5.execute("SELECT COUNT(*) FROM password_reset_otps").fetchone()[0] == 0)
    check("on delete: account -> audit.actor_id SET NULL",
          conn5.execute("SELECT actor_id FROM audit_events WHERE id='audit-a'")
          .fetchone()[0] is None)
    check("on delete: account -> members.account_id SET NULL",
          conn5.execute("SELECT account_id FROM members WHERE id='member-c'")
          .fetchone()[0] is None)
    conn5.execute("DELETE FROM workspaces WHERE id='workspace-beanboss'")
    check("on delete: workspace -> sessions CASCADE",
          conn5.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0)
    check("on delete: workspace -> audit.workspace_id SET NULL",
          conn5.execute("SELECT workspace_id FROM audit_events WHERE id='audit-a'")
          .fetchone()[0] is None)
    check("on delete: workspace -> members CASCADE (tenancy)",
          conn5.execute("SELECT COUNT(*) FROM members WHERE workspace_id='workspace-beanboss'")
          .fetchone()[0] == 0)


def main():
    test_layout()
    test_crud()
    test_migration_0008_activities_rebuild()
    test_migration_0009_backlog_rebuild()
    test_migration_0011_effort_capacity()
    test_migration_0012_auth_tenancy()
    test_foreign_keys()
    test_checks()
    test_acyclic()
    test_on_delete()
    passed = sum(1 for _, ok in RESULTS if ok)
    total = len(RESULTS)
    print(f"\n{passed}/{total} checks passed")
    if passed == total:
        print("ALL SQLITE SCHEMA TESTS PASSED")
        return 0
    for label, ok in RESULTS:
        if not ok:
            print("  FAILED:", label)
    return 1


if __name__ == "__main__":
    sys.exit(main())

