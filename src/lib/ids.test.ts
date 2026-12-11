import { describe, expect, it } from "vitest";
import { createEntityId, createId, displayKey } from "./ids";

const WIRE_ID_PATTERNS = {
  task: /^task-[a-z0-9-]+$/,
  project: /^project-[a-z0-9-]+$/,
  story: /^story-[a-z0-9-]+$/,
  team: /^team-[a-z0-9-]+$/,
  member: /^member-[a-z0-9-]+$/,
  activity: /^activity-[a-z0-9-]+$/,
} as const;

describe("createId", () => {
  it("is unique across many calls", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => createId()));
    expect(ids.size).toBe(1000);
  });

  it("uses the native UUID format when available", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(createId()).toMatch(uuid);
  });
});

describe("createEntityId", () => {
  it("prefixes the id with the kind so references are self-describing", () => {
    for (const kind of Object.keys(WIRE_ID_PATTERNS) as Array<keyof typeof WIRE_ID_PATTERNS>) {
      expect(createEntityId(kind)).toMatch(WIRE_ID_PATTERNS[kind]);
    }
  });

  it("stays unique", () => {
    const ids = new Set(Array.from({ length: 200 }, () => createEntityId("task")));
    expect(ids.size).toBe(200);
  });
});

describe("displayKey", () => {
  it("is stable for the same id", () => {
    expect(displayKey("task-abc123", "BB")).toBe(displayKey("task-abc123", "BB"));
  });

  it("uses the last six alphanumeric characters, uppercased", () => {
    expect(displayKey("task-abc123", "BB")).toBe("BB-ABC123");
    expect(displayKey("task-abcdef123456", "BB")).toBe("BB-123456");
  });

  it("keeps letters of any case and strips everything else", () => {
    expect(displayKey("task-ABC", "BB")).toBe("BB-ASKABC");
  });

  it("falls back to zeros when the id has no alphanumeric tail", () => {
    expect(displayKey("----", "ST")).toBe("ST-000000");
    expect(displayKey("task----", "ST")).toBe("ST-TASK"); // the prefix letters still count
  });
});
