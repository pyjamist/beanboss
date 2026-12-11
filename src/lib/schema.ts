/**
 * TypeScript consumer of the BeanBoss workspace file format.
 *
 * The authoritative spec is the Python/Pydantic package in `schema/`
 * (docs/DATA_MODEL_DESIGN.md). This module must accept and reject exactly
 * what the Pydantic models do - proven by the shared fixtures in
 * `schema/fixtures/` - and export the same canonical bytes: snake_case keys,
 * fixed field order, ISO-8601 UTC `Z` timestamps at second precision,
 * 2-space indent, one trailing newline.
 *
 * WIRE v1.4 (User Login epic): runtime AND parser are v1.4 - the E39.3
 * server cutover and the E39.4 client cutover landed together (DESIGN.md §2
 * "Runtime atomicity"). SCHEMA_VERSION is "1.4"; toWire/fromWire map the
 * members/assignee/author shapes; parseWorkspace accepts v1.0-v1.4 files via
 * the migration chain (migrate13 performs the Owner -> Member cutover for
 * older exports). Field order matches schema/models.py byte-for-byte
 * (proven by schema-crosscheck.js).
 */
import { REACTION_EMOJIS } from "./types";
import type {
  ActivityEvent,
  ActivityType,
  CommentReaction,
  Label,
  Member,
  MemberRole,
  Project,
  ProjectStatus,
  ReactionEmoji,
  Story,
  Task,
  TaskComment,
  TaskPriority,
  TaskStatus,
  Team,
  Workspace,
} from "./types";

/**
 * The version the runtime stamps on request bodies and exports (wire v1.4 -
 * the E39.3/E39.4 atomic cutover; parseWorkspace still ACCEPTS v1.0-v1.3
 * files via the migration chain).
 */
export const SCHEMA_VERSION = "1.4";
export const EXPORT_FILE_NAME = "beanboss-workspace.json";

// ---------------------------------------------------------------------------
// Wire (file) shapes - snake_case, exactly as workspace.schema.json defines.
// ---------------------------------------------------------------------------

export interface WireTeam {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface WireProject {
  id: string;
  name: string;
  description: string;
  status: string;
  progress: number;
  created_at: string;
  updated_at: string;
}

export interface WireStory {
  id: string;
  name: string;
  description: string;
  progress: number;
  created_at: string;
  updated_at: string;
}

export interface WireLabel {
  id: string;
  name: string;
  color: string;
}

export interface WireTask {
  id: string;
  title: string;
  description: string;
  /** The assignee is OPTIONAL (wire v1.4, D5): null = Unassigned. */
  assignee_id: string | null;
  project_id: string;
  story_id: string;
  parent_id: string | null;
  status: string;
  priority: string;
  due_date: string;
  depends_on: string[];
  label_ids: string[];
  created_at: string;
  updated_at: string;
  status_changed_at: string;
  /** Estimated effort in hours; 0 < value <= 100000. */
  estimated_effort_hours: number;
}

export interface WireTaskComment {
  id: string;
  task_id: string;
  author_id: string | null;
  body: string;
  created_at: string;
  updated_at: string;
}

export interface WireCommentReaction {
  id: string;
  comment_id: string;
  /** The person the reaction is BY (wire v1.4: renamed from owner_id - the
   *  "owner" concept is fully deprecated; docs/auth/TERMINOLOGY.md §2). */
  author_id: string;
  emoji: string;
  created_at: string;
}

export interface WireActivity {
  id: string;
  type: string;
  entity_type: string | null;
  entity_id: string | null;
  entity_label: string | null;
  message: string;
  timestamp: string;
}

/** The workspace root block (wire v1.4): the document is per-workspace. */
export interface WireWorkspace {
  id: string;
  name: string;
  /** The workspace-level responsibility - a manager-role Member or null. */
  assignee_member_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Wire v1.4: a Member is a person IN the workspace (the Owner entity is
 *  fully deprecated - docs/auth/TERMINOLOGY.md). */
export interface WireMember {
  id: string;
  name: string;
  /** Many-to-many team membership (D6); may be empty. */
  team_ids: string[];
  /** Effective working hours per day; 0 < value <= 24. */
  capacity_hours_per_day: number;
  /** Per-workspace role: "manager" | "developer". */
  role: string;
  /** The linked login account (accounts live outside the workspace
   *  document - pattern-checked here, existence-checked by the service). */
  account_id: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * The wire v1.4 document - the RUNTIME contract (toWire requests / raw
 * server documents through fromWire) and the parser's output. Field order
 * is the canonical export order (byte-identical to schema/models.py, proven
 * by schema-crosscheck.js).
 */
export interface WireDocument {
  schema_version: string;
  exported_at: string;
  workspace: WireWorkspace;
  teams: WireTeam[];
  members: WireMember[];
  projects: WireProject[];
  stories: WireStory[];
  labels: WireLabel[];
  tasks: WireTask[];
  task_comments: WireTaskComment[];
  comment_reactions: WireCommentReaction[];
  activities: WireActivity[];
}

export type ParseResult =
  | { ok: true; doc: WireDocument }
  | { ok: false; errors: string[] };

// ---------------------------------------------------------------------------
// Validation primitives (mirroring schema/models.py field-level rules).
// ---------------------------------------------------------------------------

const ID_PATTERNS: Record<string, RegExp> = {
  team: /^team-[a-z0-9-]+$/,
  member: /^member-[a-z0-9-]+$/,
  account: /^account-[a-z0-9-]+$/,
  workspace: /^workspace-[a-z0-9-]+$/,
  project: /^project-[a-z0-9-]+$/,
  story: /^story-[a-z0-9-]+$/,
  task: /^task-[a-z0-9-]+$/,
  label: /^label-[a-z0-9-]+$/,
  comment: /^comment-[a-z0-9-]+$/,
  reaction: /^reaction-[a-z0-9-]+$/,
};

const TASK_STATUSES = ["todo", "in_progress", "paused", "done"];
const TASK_PRIORITIES = ["low", "medium", "high"];
const PROJECT_STATUSES = ["active", "planning", "on_hold", "completed"];
/** Wire v1.4: the per-workspace role (docs/auth/DESIGN.md §3). */
const MEMBER_ROLES = ["manager", "developer"];
const ACTIVITY_TYPES = [
  "task_created",
  "task_updated",
  "task_status_changed",
  "task_deleted",
  "project_created",
  "project_updated",
  "project_deleted",
  "story_created",
  "story_updated",
  "story_deleted",
  "team_created",
  "team_updated",
  "team_deleted",
  "member_created",
  "member_updated",
  "member_deleted",
  "system",
];
const ENTITY_TYPES = ["task", "project", "story", "team", "member"];
const VERSION_PATTERN = /^\d+\.\d+$/;

/** ISO-8601 UTC with a Z suffix; fractional seconds are tolerated on import. */
function isIsoZTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(value)
  );
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Check the keys of one object against the wire shape: unknown keys and
 * missing required keys are both errors (extra="forbid"; files must carry
 * every field explicitly).
 */
function checkKeys(
  path: string,
  value: Record<string, unknown>,
  allowed: string[],
  errors: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${path}.${key}: unknown field`);
  }
  for (const key of allowed) {
    if (!(key in value)) errors.push(`${path}.${key}: field is required`);
  }
}

function checkString(
  path: string,
  value: unknown,
  errors: string[],
  opts: { minLength?: number; maxLength?: number; pattern?: RegExp; patternHint?: string },
): void {
  if (typeof value !== "string") {
    errors.push(`${path}: expected a string`);
    return;
  }
  if (opts.minLength !== undefined && value.length < opts.minLength) {
    errors.push(`${path}: must be at least ${opts.minLength} characters`);
  }
  if (opts.maxLength !== undefined && value.length > opts.maxLength) {
    errors.push(`${path}: must be at most ${opts.maxLength} characters`);
  }
  if (opts.pattern !== undefined && !opts.pattern.test(value)) {
    errors.push(
      opts.patternHint !== undefined
        ? `${path} '${value}' does not match ${opts.patternHint}`
        : `${path} '${value}' has an invalid format`,
    );
  }
}

function checkEnum(path: string, value: unknown, allowed: string[], errors: string[]): void {
  if (typeof value !== "string" || !allowed.includes(value)) {
    errors.push(`${path}: expected one of ${allowed.join(", ")}`);
  }
}

function checkInt(
  path: string,
  value: unknown,
  min: number,
  max: number,
  errors: string[],
): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    errors.push(`${path}: expected an integer between ${min} and ${max}`);
  }
}

/** Fractional hours (wire v1.3): a finite number with 0 < value <= max. */
function checkHours(path: string, value: unknown, max: number, errors: string[]): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > max) {
    errors.push(`${path}: expected hours > 0 and <= ${max}`);
  }
}

function checkNullableString(path: string, value: unknown, errors: string[]): void {
  if (value !== null && typeof value !== "string") {
    errors.push(`${path}: expected a string or null`);
  }
}

/** Timestamp field: string, ISO-8601 UTC with Z (fractional seconds allowed). */
function checkTimestamp(path: string, value: unknown, errors: string[]): void {
  if (!isIsoZTimestamp(value)) {
    errors.push(
      `${path}: '${String(value)}' is not an ISO-8601 UTC timestamp with a Z suffix`,
    );
  }
}

const NAME = { minLength: 1, maxLength: 80 };

// ---------------------------------------------------------------------------
// Per-collection field validation (paths mirror the Python error locations).
// ---------------------------------------------------------------------------

function validateTeam(i: number, raw: unknown, errors: string[]): void {
  const path = `teams[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(path, raw, ["id", "name", "description", "created_at", "updated_at"], errors);
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.team });
  checkString(`${path}.name`, raw.name, errors, NAME);
  checkString(`${path}.description`, raw.description, errors, { maxLength: 300 });
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
}

/** Wire v1.4: a Member is a person IN the workspace (the Owner entity is
 *  fully deprecated - docs/auth/TERMINOLOGY.md). team_ids is the
 *  many-to-many membership (D6); role is the per-workspace privilege;
 *  account_id links the optional login account (accounts live outside the
 *  workspace document - pattern-checked here, existence-checked by the
 *  service against the accounts table). */
function validateMember(i: number, raw: unknown, errors: string[]): void {
  const path = `members[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(
    path,
    raw,
    ["id", "name", "team_ids", "capacity_hours_per_day", "role", "account_id", "created_at", "updated_at"],
    errors,
  );
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.member });
  checkString(`${path}.name`, raw.name, errors, NAME);
  if (
    !Array.isArray(raw.team_ids) ||
    !raw.team_ids.every((id) => typeof id === "string" && id.length > 0)
  ) {
    errors.push(`${path}.team_ids: expected an array of team ids`);
  }
  checkHours(`${path}.capacity_hours_per_day`, raw.capacity_hours_per_day, 24, errors);
  checkEnum(`${path}.role`, raw.role, MEMBER_ROLES, errors);
  if (raw.account_id !== null) {
    checkString(`${path}.account_id`, raw.account_id, errors, { pattern: ID_PATTERNS.account });
  }
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
}

/** Wire v1.4: the workspace root block (the document is per-workspace). */
function validateWorkspace(raw: unknown, errors: string[]): void {
  const path = "workspace";
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(path, raw, ["id", "name", "assignee_member_id", "created_at", "updated_at"], errors);
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.workspace });
  checkString(`${path}.name`, raw.name, errors, NAME);
  // A reference field (v1.3 convention): no field-level pattern - checkRef
  // below enforces the member- prefix; null means "no one holds it yet".
  if (raw.assignee_member_id !== null) {
    checkString(`${path}.assignee_member_id`, raw.assignee_member_id, errors, { minLength: 1 });
  }
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
}

function validateProject(i: number, raw: unknown, errors: string[]): void {
  const path = `projects[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(
    path,
    raw,
    ["id", "name", "description", "status", "progress", "created_at", "updated_at"],
    errors,
  );
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.project });
  checkString(`${path}.name`, raw.name, errors, NAME);
  checkString(`${path}.description`, raw.description, errors, { maxLength: 300 });
  checkEnum(`${path}.status`, raw.status, PROJECT_STATUSES, errors);
  checkInt(`${path}.progress`, raw.progress, 0, 100, errors);
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
}

function validateStory(i: number, raw: unknown, errors: string[]): void {
  const path = `stories[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(
    path,
    raw,
    ["id", "name", "description", "progress", "created_at", "updated_at"],
    errors,
  );
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.story });
  checkString(`${path}.name`, raw.name, errors, NAME);
  checkString(`${path}.description`, raw.description, errors, { maxLength: 300 });
  checkInt(`${path}.progress`, raw.progress, 0, 100, errors);
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
}

function validateLabel(i: number, raw: unknown, errors: string[]): void {
  const path = `labels[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(path, raw, ["id", "name", "color"], errors);
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.label });
  checkString(`${path}.name`, raw.name, errors, { minLength: 1, maxLength: 24 });
  checkString(`${path}.color`, raw.color, errors, { pattern: /^#[0-9a-f]{6}$/ });
}

function validateTask(i: number, raw: unknown, errors: string[]): void {
  const path = `tasks[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(
    path,
    raw,
    [
      "id",
      "title",
      "description",
      "assignee_id",
      "project_id",
      "story_id",
      "parent_id",
      "status",
      "priority",
      "due_date",
      "depends_on",
      "label_ids",
      "created_at",
      "updated_at",
      "status_changed_at",
      "estimated_effort_hours",
    ],
    errors,
  );
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.task });
  checkString(`${path}.title`, raw.title, errors, { minLength: 1, maxLength: 120 });
  checkString(`${path}.description`, raw.description, errors, { maxLength: 2000 });
  // Wire v1.4 (D5): the assignee is OPTIONAL - null (Unassigned) or a member
  // id. Reference fields carry no field-level pattern (v1.3 convention):
  // checkRef below enforces the member- prefix and existence. A missing key
  // stays an error (checkKeys above); a null value is valid.
  if (raw.assignee_id !== null && raw.assignee_id !== undefined) {
    checkString(`${path}.assignee_id`, raw.assignee_id, errors, { minLength: 1 });
  }
  checkString(`${path}.project_id`, raw.project_id, errors, { minLength: 1 });
  checkString(`${path}.story_id`, raw.story_id, errors, { minLength: 1 });
  checkNullableString(`${path}.parent_id`, raw.parent_id, errors);
  checkEnum(`${path}.status`, raw.status, TASK_STATUSES, errors);
  checkEnum(`${path}.priority`, raw.priority, TASK_PRIORITIES, errors);
  if (!isCalendarDate(raw.due_date)) {
    errors.push(`${path}.due_date: '${String(raw.due_date)}' is not a YYYY-MM-DD calendar date`);
  }
  if (
    !Array.isArray(raw.depends_on) ||
    !raw.depends_on.every((dep) => typeof dep === "string" && dep.length > 0)
  ) {
    errors.push(`${path}.depends_on: expected an array of task ids`);
  }
  if (
    !Array.isArray(raw.label_ids) ||
    !raw.label_ids.every((lid) => typeof lid === "string" && lid.length > 0)
  ) {
    errors.push(`${path}.label_ids: expected an array of label ids`);
  }
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
  checkTimestamp(`${path}.status_changed_at`, raw.status_changed_at, errors);
  checkHours(`${path}.estimated_effort_hours`, raw.estimated_effort_hours, 100000, errors);
}

function validateActivity(i: number, raw: unknown, errors: string[]): void {
  const path = `activities[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(
    path,
    raw,
    ["id", "type", "entity_type", "entity_id", "entity_label", "message", "timestamp"],
    errors,
  );
  checkString(`${path}.id`, raw.id, errors, { minLength: 1 });
  checkEnum(`${path}.type`, raw.type, ACTIVITY_TYPES, errors);
  if (raw.entity_type !== null && !ENTITY_TYPES.includes(raw.entity_type as string)) {
    errors.push(`${path}.entity_type: expected one of ${ENTITY_TYPES.join(", ")} or null`);
  }
  checkNullableString(`${path}.entity_id`, raw.entity_id, errors);
  checkNullableString(`${path}.entity_label`, raw.entity_label, errors);
  if (raw.entity_label !== null) {
    checkString(`${path}.entity_label`, raw.entity_label, errors, { maxLength: 120 });
  }
  checkString(`${path}.message`, raw.message, errors, { minLength: 1, maxLength: 300 });
  checkTimestamp(`${path}.timestamp`, raw.timestamp, errors);
}

function validateComment(i: number, raw: unknown, errors: string[]): void {
  const path = `task_comments[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(
    path,
    raw,
    ["id", "task_id", "author_id", "body", "created_at", "updated_at"],
    errors,
  );
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.comment });
  checkString(`${path}.task_id`, raw.task_id, errors, { minLength: 1 });
  checkNullableString(`${path}.author_id`, raw.author_id, errors);
  checkString(`${path}.body`, raw.body, errors, { minLength: 1, maxLength: 2000 });
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
  checkTimestamp(`${path}.updated_at`, raw.updated_at, errors);
}

function validateReaction(i: number, raw: unknown, errors: string[]): void {
  const path = `comment_reactions[${i}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${path}: expected an object`);
    return;
  }
  checkKeys(path, raw, ["id", "comment_id", "author_id", "emoji", "created_at"], errors);
  checkString(`${path}.id`, raw.id, errors, { pattern: ID_PATTERNS.reaction });
  checkString(`${path}.comment_id`, raw.comment_id, errors, { minLength: 1 });
  // Wire v1.4: owner_id -> author_id (the person the reaction is BY - the
  // "owner" concept is fully deprecated; docs/auth/TERMINOLOGY.md §2). Like
  // every reference field, no field-level pattern: checkRef enforces prefix
  // discipline and existence below.
  checkString(`${path}.author_id`, raw.author_id, errors, { minLength: 1 });
  checkEnum(`${path}.emoji`, raw.emoji, [...REACTION_EMOJIS], errors);
  checkTimestamp(`${path}.created_at`, raw.created_at, errors);
}

// ---------------------------------------------------------------------------
// Import: version gate -> ordered migrations -> full validation.
// Files are all-or-nothing (§3.3): any violated rule rejects the whole file.
// ---------------------------------------------------------------------------

function migrate01(raw: Record<string, unknown>): Record<string, unknown> {
  const next = { ...raw };
  if (Array.isArray(next.projects)) {
    next.projects = next.projects.map((project) => {
      if (!isPlainObject(project)) return project;
      return { ...project, created_at: project.created_at ?? project.updated_at };
    });
  }
  if (Array.isArray(next.tasks)) {
    next.tasks = next.tasks.map((task) => {
      if (!isPlainObject(task)) return task;
      return { ...task, depends_on: task.depends_on ?? [] };
    });
  }
  next.schema_version = "1.0";
  return next;
}

function migrate10(raw: Record<string, unknown>): Record<string, unknown> {
  const next = { ...raw };
  next.labels = raw.labels ?? [];
  // Wire v1.1 discussion: 1.0 files predate comments - default to empty,
  // exactly as the Pydantic models' default_factory does.
  next.task_comments = raw.task_comments ?? [];
  next.comment_reactions = raw.comment_reactions ?? [];
  if (Array.isArray(next.tasks)) {
    next.tasks = next.tasks.map((task) => {
      if (!isPlainObject(task)) return task;
      return {
        ...task,
        label_ids: task.label_ids ?? [],
        parent_id: task.parent_id ?? null,
        // A 1.0 file has no finer history than its last update.
        status_changed_at: task.status_changed_at ?? task.updated_at,
      };
    });
  }
  next.schema_version = "1.1";
  return next;
}

function migrate11(raw: Record<string, unknown>): Record<string, unknown> {
  // Wire v1.2 (user decision D-E20): Project and Story become required on
  // tasks. Tasks with null/missing links are assigned the default "Backlog"
  // project/story; if the document does not define them, they are created
  // with deterministic values - mirrors migration 0009 for the live DB.
  const next = { ...raw };
  const TS = "2026-11-30T00:00:00Z";
  const projects = (Array.isArray(raw.projects) ? raw.projects : [])
    .map((p) => ({ ...(p as Record<string, unknown>) }));
  const stories = (Array.isArray(raw.stories) ? raw.stories : [])
    .map((s) => ({ ...(s as Record<string, unknown>) }));
  if (!projects.some((p) => p.id === "project-backlog")) {
    projects.push({
      id: "project-backlog", name: "Backlog",
      description: "Default project: tasks without a project land here.",
      status: "active", progress: 0, created_at: TS, updated_at: TS,
    });
  }
  if (!stories.some((s) => s.id === "story-backlog")) {
    stories.push({
      id: "story-backlog", name: "Backlog",
      description: "Default story: tasks without a story land here.",
      progress: 0, created_at: TS, updated_at: TS,
    });
  }
  next.projects = projects;
  next.stories = stories;
  next.tasks = (Array.isArray(raw.tasks) ? raw.tasks : []).map((task) => {
    if (!isPlainObject(task)) return task;
    const t = task as Record<string, unknown>;
    return {
      ...t,
      project_id: (typeof t.project_id === "string" && t.project_id) || "project-backlog",
      story_id: (typeof t.story_id === "string" && t.story_id) || "story-backlog",
    };
  });
  next.schema_version = "1.2";
  return next;
}

function migrate12(raw: Record<string, unknown>): Record<string, unknown> {
  // Wire v1.3 (planning effort, migration 0011): tasks gain
  // estimated_effort_hours and owners gain capacity_hours_per_day. A 1.2
  // file has no history for either, so both backfill to the 8h default
  // (one workday) - mirroring the column defaults migration 0011 applies
  // to the live database.
  const next = { ...raw };
  if (Array.isArray(next.owners)) {
    next.owners = next.owners.map((owner) => {
      if (!isPlainObject(owner)) return owner;
      return { ...owner, capacity_hours_per_day: owner.capacity_hours_per_day ?? 8 };
    });
  }
  if (Array.isArray(next.tasks)) {
    next.tasks = next.tasks.map((task) => {
      if (!isPlainObject(task)) return task;
      return { ...task, estimated_effort_hours: task.estimated_effort_hours ?? 8 };
    });
  }
  next.schema_version = "1.3";
  return next;
}

function migrate13(raw: Record<string, unknown>): Record<string, unknown> {
  // Wire v1.4 (User Login epic): the per-workspace document and the complete
  // Owner -> Member deprecation (docs/auth/DESIGN.md §3). Deliberately
  // tolerant in BOTH directions: the chain may run on documents whose version
  // stamp trails their shape, and a MALFORMED old file must stay malformed -
  // missing keys are never invented (validation rejects them, exactly as the
  // v1.3 rules did; the reject_missing_owner fixture pins that agreement).
  const next = { ...raw };

  // 1. The workspace block. Deterministic: the timestamps ride on the
  //    document's own exported_at, so re-importing a migrated file is
  //    byte-stable (the crosscheck's stability guarantee).
  if (!isPlainObject(next.workspace)) {
    const stamp = typeof raw.exported_at === "string" ? raw.exported_at : "";
    next.workspace = {
      id: "workspace-legacy",
      name: "BeanBoss",
      assignee_member_id: null,
      created_at: stamp,
      updated_at: stamp,
    };
  }

  // Ids and person references: owner-* -> member-* (a pure prefix swap - a
  // valid v1.3 document cannot contain member-* ids, so it is a bijection).
  const toMemberId = (value: unknown): unknown =>
    typeof value === "string" && value.startsWith("owner-")
      ? "member-" + value.slice("owner-".length)
      : value;

  // 2. owners -> members: team_id -> team_ids [team_id] (many-to-many starts
  //    from single membership), role defaults to developer (the safe default
  //    for legacy people - an imported file grants no privileges),
  //    account_id null (accounts are auth-domain, not workspace data).
  if (Array.isArray(raw.owners)) {
    next.members = (raw.owners as unknown[]).map((owner) => {
      if (!isPlainObject(owner)) return owner;
      const { team_id, ...rest } = owner as Record<string, unknown>;
      return {
        ...rest,
        id: toMemberId(rest.id),
        team_ids: [team_id],
        role: "developer",
        account_id: null,
      };
    });
    delete next.owners;
  } else if (!("members" in next)) {
    next.members = [];
  }

  // 3. tasks.owner_id -> assignee_id (the value may legitimately be null
  //    from v1.4 on; a MISSING key stays missing -> validation rejects it).
  if (Array.isArray(next.tasks)) {
    next.tasks = (next.tasks as unknown[]).map((task) => {
      if (!isPlainObject(task)) return task;
      const t = task as Record<string, unknown>;
      if (!("owner_id" in t)) return t;
      const { owner_id, ...rest } = t;
      return { ...rest, assignee_id: toMemberId(owner_id) };
    });
  }

  // 4. Person references on the discussion collections: comments keep
  //    author_id (values rewritten); reactions rename owner_id -> author_id
  //    (the "owner" concept is fully deprecated - TERMINOLOGY.md §2).
  if (Array.isArray(next.task_comments)) {
    next.task_comments = (next.task_comments as unknown[]).map((comment) => {
      if (!isPlainObject(comment)) return comment;
      const c = comment as Record<string, unknown>;
      if (!("author_id" in c)) return c;
      const { author_id, ...rest } = c;
      return { ...rest, author_id: toMemberId(author_id) };
    });
  }
  if (Array.isArray(next.comment_reactions)) {
    next.comment_reactions = (next.comment_reactions as unknown[]).map((reaction) => {
      if (!isPlainObject(reaction)) return reaction;
      const r = reaction as Record<string, unknown>;
      if (!("owner_id" in r)) return r;
      const { owner_id, ...rest } = r;
      return { ...rest, author_id: toMemberId(owner_id) };
    });
  }

  // 5. Activity vocabulary: owner_* types, the owner entity type, and the
  //    entity ids. Prose messages are history and stay as recorded.
  if (Array.isArray(next.activities)) {
    next.activities = (next.activities as unknown[]).map((event) => {
      if (!isPlainObject(event)) return event;
      const e = { ...(event as Record<string, unknown>) };
      if (typeof e.type === "string" && e.type.startsWith("owner_")) {
        e.type = "member_" + e.type.slice("owner_".length);
      }
      if (e.entity_type === "owner") e.entity_type = "member";
      if ("entity_id" in e) e.entity_id = toMemberId(e.entity_id);
      return e;
    });
  }

  next.schema_version = "1.4";
  return next;
}

export function parseWorkspace(text: string): ParseResult {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [`not valid JSON: ${String(error)}`] };
  }
  if (!isPlainObject(payload)) {
    return { ok: false, errors: ["workspace file must contain a single JSON object"] };
  }

  const version = payload.schema_version;
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    return {
      ok: false,
      errors: [`schema_version: ${JSON.stringify(version)} is not a MAJOR.MINOR version string`],
    };
  }
  const [majorRaw, minorRaw] = version.split(".");
  const major = Number(majorRaw);
  const minor = Number(minorRaw);
  if (major > 1) {
    return {
      ok: false,
      errors: [`schema_version: unsupported major ${major} (this app imports up to 1.x)`],
    };
  }
  let raw = payload;
  if (major < 1) {
    if (major === 0 && minor === 1) {
      raw = migrate01(raw);
      // 0.1 -> 1.0 -> 1.1 -> 1.2 -> 1.3 -> 1.4: each step gains its version's
      // shape (labels + label_ids; required project/story with Backlog
      // defaults; planning effort 8h defaults), and the final step is the
      // Owner -> Member / per-workspace cutover.
      raw = migrate10(raw);
      raw = migrate11(raw);
      raw = migrate12(raw);
      raw = migrate13(raw);
    } else {
      return {
        ok: false,
        errors: [`schema_version: unsupported ${major}.${minor} (no migration path)`],
      };
    }
  } else if (minor < 1) {
    // 1.0 -> 1.1 -> 1.2 -> 1.3 -> 1.4.
    raw = migrate10(raw);
    raw = migrate11(raw);
    raw = migrate12(raw);
    raw = migrate13(raw);
  } else if (minor < 2) {
    // 1.1 -> 1.2 (required project/story) -> 1.3 (planning effort) -> 1.4.
    raw = migrate11(raw);
    raw = migrate12(raw);
    raw = migrate13(raw);
  } else if (minor < 3) {
    // 1.2 -> 1.3: estimated effort + capacity (8h defaults) -> 1.4.
    raw = migrate12(raw);
    raw = migrate13(raw);
  } else if (minor < 4) {
    // 1.3 -> 1.4: the Owner -> Member deprecation + the workspace block.
    raw = migrate13(raw);
  } else if (minor !== 4) {
    return {
      ok: false,
      errors: [`schema_version: unsupported ${major}.${minor} (no migration path)`],
    };
  }
  // minor === 4 is the latest wire version - pass through as-is.

  // Wire v1.1 discussion collections: a document that omits them entirely
  // defaults to empty (the Pydantic models' default_factory); a key that is
  // present must be an array (checked below).
  if (!("task_comments" in raw)) raw = { ...raw, task_comments: [] };
  if (!("comment_reactions" in raw)) raw = { ...raw, comment_reactions: [] };

  const errors: string[] = [];
  checkTimestamp("exported_at", raw.exported_at, errors);
  // Wire v1.4: the workspace root block is required (a missing/invalid one
  // reports "workspace: expected an object" like any other malformed field).
  validateWorkspace(raw.workspace, errors);
  const collections: Array<[string, unknown]> = [
    ["teams", raw.teams],
    ["members", raw.members],
    ["projects", raw.projects],
    ["stories", raw.stories],
    ["labels", raw.labels],
    ["tasks", raw.tasks],
    ["task_comments", raw.task_comments],
    ["comment_reactions", raw.comment_reactions],
    ["activities", raw.activities],
  ];
  for (const [name, value] of collections) {
    if (!Array.isArray(value)) errors.push(`${name}: expected an array`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const teams = raw.teams as unknown[];
  const members = raw.members as unknown[];
  const projects = raw.projects as unknown[];
  const stories = raw.stories as unknown[];
  const labels = raw.labels as unknown[];
  const tasks = raw.tasks as unknown[];
  const comments = raw.task_comments as unknown[];
  const reactions = raw.comment_reactions as unknown[];
  const activities = raw.activities as unknown[];
  teams.forEach((item, i) => validateTeam(i, item, errors));
  members.forEach((item, i) => validateMember(i, item, errors));
  projects.forEach((item, i) => validateProject(i, item, errors));
  stories.forEach((item, i) => validateStory(i, item, errors));
  labels.forEach((item, i) => validateLabel(i, item, errors));
  tasks.forEach((item, i) => validateTask(i, item, errors));
  comments.forEach((item, i) => validateComment(i, item, errors));
  reactions.forEach((item, i) => validateReaction(i, item, errors));
  activities.forEach((item, i) => validateActivity(i, item, errors));

  // §3.2.1 primary-key uniqueness.
  const checkUnique = (label: string, items: unknown[]) => {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      if (!isPlainObject(item) || typeof item.id !== "string") return;
      if (seen.has(item.id)) errors.push(`${label}[${i}].id duplicate primary key '${item.id}'`);
      seen.add(item.id);
    });
  };
  checkUnique("teams", teams);
  checkUnique("members", members);
  checkUnique("projects", projects);
  checkUnique("stories", stories);
  checkUnique("labels", labels);
  checkUnique("tasks", tasks);
  checkUnique("task_comments", comments);
  checkUnique("comment_reactions", reactions);
  checkUnique("activities", activities);

  const idsOf = (items: unknown[]) =>
    new Set(
      items
        .filter(
          (item): item is Record<string, unknown> =>
            isPlainObject(item) && typeof item.id === "string",
        )
        .map((item) => item.id as string),
    );
  const teamIds = idsOf(teams);
  const projectIds = idsOf(projects);
  const storyIds = idsOf(stories);
  const memberIds = idsOf(members);
  const taskIds = idsOf(tasks);
  const labelIds = idsOf(labels);

  // Label names are unique case-insensitively (the DB enforces the same
  // via UNIQUE ... COLLATE NOCASE).
  const labelNames = new Set<string>();
  labels.forEach((label, i) => {
    if (!isPlainObject(label) || typeof label.name !== "string") return;
    const lowered = label.name.toLowerCase();
    if (labelNames.has(lowered)) {
      errors.push(`labels[${i}].name duplicate label name '${label.name}' (case-insensitive)`);
    }
    labelNames.add(lowered);
  });

  // §3.2.2 foreign-key integrity (with §3.2.6 prefix discipline).
  const checkRef = (
    path: string,
    prefix: string,
    ref: unknown,
    collection: Set<string>,
    required: boolean,
  ) => {
    if (ref === null || ref === undefined) {
      if (required) errors.push(`${path}: field is required`);
      return;
    }
    if (typeof ref !== "string") return; // typed errors already reported
    if (!ref.startsWith(`${prefix}-`)) {
      errors.push(`${path} '${ref}' does not carry the ${prefix}- id prefix`);
      return;
    }
    if (!collection.has(ref)) errors.push(`${path} dangling reference '${ref}'`);
  };

  // Members (wire v1.4): every team_ids entry must exist (many-to-many, D6).
  // account_id is pattern-checked in validateMember; accounts live outside
  // the workspace document, so existence is the service's check (accounts
  // table), not the parser's.
  members.forEach((member, i) => {
    if (!isPlainObject(member)) return;
    const teamRefs = Array.isArray(member.team_ids) ? (member.team_ids as unknown[]) : [];
    teamRefs.forEach((tid, j) => {
      if (typeof tid !== "string") return; // typed errors already reported
      checkRef(`members[${i}].team_ids[${j}]`, "team", tid, teamIds, true);
    });
  });
  // The workspace assignee must reference a real member (its manager-role
  // invariant is app-enforced server-side - docs/auth/DESIGN.md §1).
  if (isPlainObject(raw.workspace)) {
    const wsAssignee = raw.workspace.assignee_member_id;
    if (wsAssignee !== null && wsAssignee !== undefined) {
      checkRef("workspace.assignee_member_id", "member", wsAssignee, memberIds, true);
    }
  }
  tasks.forEach((task, i) => {
    if (!isPlainObject(task)) return;
    // The assignee is OPTIONAL (D5): null (Unassigned) skips the reference
    // check; a dangling member id is rejected with prefix discipline.
    checkRef(`tasks[${i}].assignee_id`, "member", task.assignee_id, memberIds, false);
    checkRef(`tasks[${i}].project_id`, "project", task.project_id, projectIds, true);
    checkRef(`tasks[${i}].story_id`, "story", task.story_id, storyIds, true);
    checkRef(`tasks[${i}].parent_id`, "task", task.parent_id, taskIds, false);
    const deps = Array.isArray(task.depends_on) ? (task.depends_on as unknown[]) : [];
    const depsSeen = new Set<string>();
    deps.forEach((dep, j) => {
      if (typeof dep !== "string") return;
      const path = `tasks[${i}].depends_on[${j}]`;
      if (dep === task.id) {
        errors.push(`${path} self-dependency is not allowed`);
      } else if (depsSeen.has(dep)) {
        errors.push(`${path} duplicate dependency id '${dep}'`);
      } else {
        depsSeen.add(dep);
        checkRef(path, "task", dep, taskIds, true);
      }
    });
    const labelRefs = Array.isArray(task.label_ids) ? (task.label_ids as unknown[]) : [];
    const labelsSeen = new Set<string>();
    labelRefs.forEach((lid, j) => {
      if (typeof lid !== "string") return;
      const path = `tasks[${i}].label_ids[${j}]`;
      if (labelsSeen.has(lid)) {
        errors.push(`${path} duplicate label id '${lid}'`);
      } else {
        labelsSeen.add(lid);
        checkRef(path, "label", lid, labelIds, true);
      }
    });
  });

  // Comments + reactions (wire v1.1; v1.4 renames the reaction's owner_id to
  // author_id): FK integrity and the one-per-(comment, author, emoji)
  // reaction rule (mirrors _check_integrity).
  const commentIds = idsOf(comments);
  comments.forEach((comment, i) => {
    if (!isPlainObject(comment)) return;
    checkRef(`task_comments[${i}].task_id`, "task", comment.task_id, taskIds, true);
    if (comment.author_id !== null && comment.author_id !== undefined) {
      checkRef(`task_comments[${i}].author_id`, "member", comment.author_id, memberIds, true);
    }
  });
  const reactionKeys = new Set<string>();
  reactions.forEach((reaction, i) => {
    if (!isPlainObject(reaction)) return;
    checkRef(`comment_reactions[${i}].comment_id`, "comment", reaction.comment_id, commentIds, true);
    checkRef(`comment_reactions[${i}].author_id`, "member", reaction.author_id, memberIds, true);
    const key = `${reaction.comment_id}|${reaction.author_id}|${reaction.emoji}`;
    if (reactionKeys.has(key)) {
      errors.push(
        `comment_reactions[${i}] duplicate reaction (comment, author, emoji) ` +
          `('${reaction.comment_id}', '${reaction.author_id}', '${reaction.emoji}')`,
      );
    } else {
      reactionKeys.add(key);
    }
  });

  // Sub-task tree (wire v1.1): a single parent per task, no self-parent,
  // acyclic at any depth. A cycle is created when the task is reachable by
  // walking up the parent links from its proposed parent.
  const parentOf = new Map<string, string>();
  tasks.forEach((task) => {
    if (isPlainObject(task) && typeof task.id === "string" && typeof task.parent_id === "string") {
      parentOf.set(task.id, task.parent_id);
    }
  });
  tasks.forEach((task, i) => {
    if (!isPlainObject(task) || typeof task.parent_id !== "string") return;
    const pid = task.parent_id;
    if (pid === task.id) {
      errors.push(`tasks[${i}].parent_id self-parent is not allowed`);
      return;
    }
    let cur: string | undefined = pid;
    const seen = new Set<string>();
    while (cur !== undefined && !seen.has(cur)) {
      if (cur === task.id) {
        errors.push(`parent cycle: ${task.id} is its own descendant via ${pid}`);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  });

  // §3.2.4 acyclicity (DFS over edges whose targets exist).
  const adjacency = new Map<string, string[]>();
  tasks.forEach((task) => {
    if (!isPlainObject(task) || typeof task.id !== "string") return;
    const deps = Array.isArray(task.depends_on) ? (task.depends_on as unknown[]) : [];
    adjacency.set(
      task.id,
      deps.filter(
        (dep): dep is string =>
          typeof dep === "string" && dep !== task.id && taskIds.has(dep),
      ),
    );
  });
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  adjacency.forEach((_, id) => color.set(id, WHITE));
  const visit = (node: string, path: string[]): boolean => {
    color.set(node, GRAY);
    path.push(node);
    for (const next of adjacency.get(node) ?? []) {
      if (color.get(next) === GRAY) {
        const cycle = path.slice(path.indexOf(next)).concat(next);
        errors.push(`dependency cycle: ${cycle.join(" -> ")}`);
        path.pop();
        return true;
      }
      if (color.get(next) === WHITE && visit(next, path)) {
        path.pop();
        return true;
      }
    }
    path.pop();
    color.set(node, BLACK);
    return false;
  };
  adjacency.forEach((_, id) => {
    if (color.get(id) === WHITE) visit(id, []);
  });

  // §3.2.5 activity reference consistency.
  const collectionByIdType: Record<string, Set<string>> = {
    task: taskIds,
    project: projectIds,
    story: storyIds,
    team: teamIds,
    member: memberIds,
  };
  // The feed is a capped historical log: create/update events for an entity
  // legitimately outlive the entity once it is deleted. A reference is
  // valid when the entity exists OR the feed retains a *_deleted tombstone
  // for it (a deletion is always newer than the events it tombstones, so
  // the cap cannot evict the tombstone while keeping them).
  const tombstoned = new Set<string>();
  for (const event of activities) {
    if (
      isPlainObject(event) &&
      typeof event.type === "string" &&
      event.type.endsWith("_deleted") &&
      typeof event.entity_id === "string"
    ) {
      tombstoned.add(event.entity_id);
    }
  }
  activities.forEach((event, i) => {
    if (!isPlainObject(event)) return;
    const type = typeof event.type === "string" ? event.type : null;
    const entityType =
      event.entity_type === null || typeof event.entity_type !== "string"
        ? null
        : event.entity_type;
    if (type === "system") {
      if (entityType !== null) {
        errors.push(`activities[${i}].entity_type must be null for system events`);
      }
      return;
    }
    if (type === null) return; // enum error already reported
    if (entityType === null) {
      errors.push(`activities[${i}].entity_type is required for ${type} events`);
      return;
    }
    const entityId = event.entity_id;
    if (entityId !== null) {
      if (typeof entityId === "string") {
        if (!entityId.startsWith(`${entityType}-`)) {
          errors.push(
            `activities[${i}].entity_id '${entityId}' does not carry the ${entityType}- id prefix`,
          );
        } else if (!collectionByIdType[entityType].has(entityId) && !tombstoned.has(entityId)) {
          errors.push(`activities[${i}].entity_id dangling reference '${entityId}'`);
        }
      }
    }
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, doc: raw as unknown as WireDocument };
}

// ---------------------------------------------------------------------------
// Serialization and domain mapping (§4 canonical byte stream).
// ---------------------------------------------------------------------------

/** Normalize a parsed ISO datetime to second-precision UTC with a Z suffix. */
function canonicalTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Serialize a wire document to the canonical byte stream: fixed field order,
 * 2-space indent, second-precision Z timestamps, one trailing newline. Must
 * be byte-identical to the Python exporter for the same document.
 */
export function serializeWorkspace(doc: WireDocument): string {
  // Wire v1.4 canonical byte stream (E39.4 cutover): a single shape -
  // schema_version, exported_at, workspace, teams, members, projects,
  // stories, labels, tasks, task_comments, comment_reactions, activities.
  // Field order is byte-identical to schema/models.py (crosscheck-proven).
  const wire: WireDocument = {
    schema_version: doc.schema_version,
    exported_at: canonicalTimestamp(doc.exported_at),
    workspace: {
      id: doc.workspace.id,
      name: doc.workspace.name,
      assignee_member_id: doc.workspace.assignee_member_id,
      created_at: canonicalTimestamp(doc.workspace.created_at),
      updated_at: canonicalTimestamp(doc.workspace.updated_at),
    },
    teams: doc.teams.map((team) => ({
      id: team.id,
      name: team.name,
      description: team.description,
      created_at: canonicalTimestamp(team.created_at),
      updated_at: canonicalTimestamp(team.updated_at),
    })),
    members: doc.members.map((member) => ({
      id: member.id,
      name: member.name,
      team_ids: [...member.team_ids],
      capacity_hours_per_day: member.capacity_hours_per_day,
      role: member.role,
      account_id: member.account_id,
      created_at: canonicalTimestamp(member.created_at),
      updated_at: canonicalTimestamp(member.updated_at),
    })),
    projects: doc.projects.map((project) => ({
      id: project.id,
      name: project.name,
      description: project.description,
      status: project.status,
      progress: project.progress,
      created_at: canonicalTimestamp(project.created_at),
      updated_at: canonicalTimestamp(project.updated_at),
    })),
    stories: doc.stories.map((story) => ({
      id: story.id,
      name: story.name,
      description: story.description,
      progress: story.progress,
      created_at: canonicalTimestamp(story.created_at),
      updated_at: canonicalTimestamp(story.updated_at),
    })),
    labels: doc.labels.map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color,
    })),
    tasks: doc.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      assignee_id: task.assignee_id,
      project_id: task.project_id,
      story_id: task.story_id,
      parent_id: task.parent_id,
      status: task.status,
      priority: task.priority,
      due_date: task.due_date,
      depends_on: [...task.depends_on],
      label_ids: [...task.label_ids],
      created_at: canonicalTimestamp(task.created_at),
      updated_at: canonicalTimestamp(task.updated_at),
      status_changed_at: canonicalTimestamp(task.status_changed_at),
      estimated_effort_hours: task.estimated_effort_hours,
    })),
    task_comments: doc.task_comments.map((comment) => ({
      id: comment.id,
      task_id: comment.task_id,
      author_id: comment.author_id,
      body: comment.body,
      created_at: canonicalTimestamp(comment.created_at),
      updated_at: canonicalTimestamp(comment.updated_at),
    })),
    comment_reactions: doc.comment_reactions.map((reaction) => ({
      id: reaction.id,
      comment_id: reaction.comment_id,
      author_id: reaction.author_id,
      emoji: reaction.emoji,
      created_at: canonicalTimestamp(reaction.created_at),
    })),
    activities: doc.activities.map((event) => ({
      id: event.id,
      type: event.type,
      entity_type: event.entity_type,
      entity_id: event.entity_id,
      entity_label: event.entity_label,
      message: event.message,
      timestamp: canonicalTimestamp(event.timestamp),
    })),
  };
  return JSON.stringify(wire, null, 2) + "\n";
}

/** The app's full domain state, as held by the store (wire v1.4: the
 *  workspace block identifies the document; people are members). */
export interface WorkspaceData {
  workspace: Workspace;
  teams: Team[];
  members: Member[];
  projects: Project[];
  stories: Story[];
  labels: Label[];
  tasks: Task[];
  taskComments: TaskComment[];
  commentReactions: CommentReaction[];
  activities: ActivityEvent[];
}

/** Map domain state to a wire document ready for export (wire v1.4 - the
 *  E39.3/E39.4 atomic cutover: members, the optional assignee, the reaction
 *  author, and the workspace block). */
export function toWire(data: WorkspaceData): WireDocument {
  return {
    schema_version: SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    workspace: {
      id: data.workspace.id,
      name: data.workspace.name,
      assignee_member_id: data.workspace.assigneeMemberId,
      created_at: data.workspace.createdAt,
      updated_at: data.workspace.updatedAt,
    },
    teams: data.teams.map((team) => ({
      id: team.id,
      name: team.name,
      description: team.description,
      created_at: team.createdAt,
      updated_at: team.updatedAt,
    })),
    members: data.members.map((member) => ({
      id: member.id,
      name: member.name,
      team_ids: [...member.teamIds],
      capacity_hours_per_day: member.capacityHoursPerDay,
      role: member.role,
      account_id: member.accountId,
      created_at: member.createdAt,
      updated_at: member.updatedAt,
    })),
    projects: data.projects.map((project) => ({
      id: project.id,
      name: project.name,
      description: project.description,
      status: project.status,
      progress: project.progress,
      created_at: project.createdAt,
      updated_at: project.updatedAt,
    })),
    stories: data.stories.map((story) => ({
      id: story.id,
      name: story.name,
      description: story.description,
      progress: story.progress,
      created_at: story.createdAt,
      updated_at: story.updatedAt,
    })),
    labels: data.labels.map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color,
    })),
    tasks: data.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      assignee_id: task.assigneeId,
      project_id: task.projectId,
      story_id: task.storyId,
      parent_id: task.parentId,
      status: task.status,
      priority: task.priority,
      due_date: task.dueDate,
      depends_on: [...task.dependsOn],
      label_ids: [...task.labelIds],
      created_at: task.createdAt,
      updated_at: task.updatedAt,
      status_changed_at: task.statusChangedAt,
      estimated_effort_hours: task.estimatedEffortHours,
    })),
    task_comments: data.taskComments.map((comment) => ({
      id: comment.id,
      task_id: comment.taskId,
      author_id: comment.authorId,
      body: comment.body,
      created_at: comment.createdAt,
      updated_at: comment.updatedAt,
    })),
    comment_reactions: data.commentReactions.map((reaction) => ({
      id: reaction.id,
      comment_id: reaction.commentId,
      author_id: reaction.authorId,
      emoji: reaction.emoji,
      created_at: reaction.createdAt,
    })),
    activities: data.activities.map((event) => ({
      id: event.id,
      type: event.type,
      entity_type: event.entityType,
      entity_id: event.entityId,
      entity_label: event.entityLabel,
      message: event.message,
      timestamp: event.timestamp,
    })),
  };
}

/** Map a wire document back to domain state for import (wire v1.4). */
export function fromWire(doc: WireDocument): WorkspaceData {
  return {
    workspace: {
      id: doc.workspace.id,
      name: doc.workspace.name,
      assigneeMemberId: doc.workspace.assignee_member_id,
      createdAt: doc.workspace.created_at,
      updatedAt: doc.workspace.updated_at,
    },
    teams: doc.teams.map((team) => ({
      id: team.id,
      name: team.name,
      description: team.description,
      createdAt: team.created_at,
      updatedAt: team.updated_at,
    })),
    members: doc.members.map((member) => ({
      id: member.id,
      name: member.name,
      teamIds: [...member.team_ids],
      capacityHoursPerDay: member.capacity_hours_per_day ?? 8,
      role: member.role as MemberRole,
      accountId: member.account_id,
      createdAt: member.created_at,
      updatedAt: member.updated_at,
    })),
    projects: doc.projects.map((project) => ({
      id: project.id,
      name: project.name,
      description: project.description,
      status: project.status as ProjectStatus,
      progress: project.progress,
      createdAt: project.created_at,
      updatedAt: project.updated_at,
    })),
    stories: doc.stories.map((story) => ({
      id: story.id,
      name: story.name,
      description: story.description,
      progress: story.progress,
      createdAt: story.created_at,
      updatedAt: story.updated_at,
    })),
    labels: doc.labels.map((label) => ({
      id: label.id,
      name: label.name,
      color: label.color,
    })),
    tasks: doc.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      projectId: task.project_id,
      // The assignee is nullable (wire v1.4, D5): null = Unassigned - no
      // empty-string sentinel to normalize any more.
      assigneeId: task.assignee_id,
      storyId: task.story_id,
      parentId: task.parent_id,
      dependsOn: [...task.depends_on],
      labelIds: [...task.label_ids],
      status: task.status as TaskStatus,
      priority: task.priority as TaskPriority,
      dueDate: task.due_date,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
      statusChangedAt: task.status_changed_at,
      estimatedEffortHours: task.estimated_effort_hours ?? 8,
    })),
    taskComments: doc.task_comments.map((comment) => ({
      id: comment.id,
      taskId: comment.task_id,
      authorId: comment.author_id,
      body: comment.body,
      createdAt: comment.created_at,
      updatedAt: comment.updated_at,
    })),
    commentReactions: doc.comment_reactions.map((reaction) => ({
      id: reaction.id,
      commentId: reaction.comment_id,
      authorId: reaction.author_id,
      emoji: reaction.emoji as ReactionEmoji,
      createdAt: reaction.created_at,
    })),
    activities: doc.activities.map((event) => ({
      id: event.id,
      type: event.type as ActivityType,
      entityType: event.entity_type as ActivityEvent["entityType"],
      entityId: event.entity_id,
      entityLabel: event.entity_label,
      message: event.message,
      timestamp: event.timestamp,
    })),
  };
}
