import { describe, expect, it } from "vitest";
import {
  validateEffortHours,
  validateNameDescription,
  validateMemberDraft,
  validateProgress,
  validateProjectDraft,
  validateStoryDraft,
  validateTeamDraft,
} from "./entities";

describe("validateNameDescription", () => {
  it("requires a name", () => {
    expect(validateNameDescription("", "x").name).toBe("A name is required.");
    expect(validateNameDescription("   ", "x").name).toBe("A name is required.");
  });

  it("caps the name at 80 characters", () => {
    expect(validateNameDescription("a".repeat(80), "").name).toBeUndefined();
    expect(validateNameDescription("a".repeat(81), "").name).toBe(
      "Keep the name under 80 characters.",
    );
  });

  it("caps the description at 300 characters", () => {
    expect(validateNameDescription("n", "a".repeat(300)).description).toBeUndefined();
    expect(validateNameDescription("n", "a".repeat(301)).description).toBe(
      "Keep the description under 300 characters.",
    );
  });

  it("accepts a clean draft", () => {
    expect(validateNameDescription("Project", "Some description")).toEqual({});
  });
});

describe("validateProgress", () => {
  it("rejects empty, fractional, and out-of-range values", () => {
    for (const value of ["", "  ", "5.5", "-1", "101", "abc"]) {
      expect(validateProgress(value)).toBe("Enter a whole number between 0 and 100.");
    }
  });

  it("accepts 0, 50, and 100", () => {
    for (const value of ["0", "50", "100", " 50 "]) {
      expect(validateProgress(value)).toBeUndefined();
    }
  });
});

describe("entity draft validators", () => {
  it("project: combines name/description/progress errors", () => {
    const errors = validateProjectDraft({ name: "", description: "", progress: "" });
    expect(errors.name).toBe("A name is required.");
    expect(errors.progress).toBe("Enter a whole number between 0 and 100.");
    expect(validateProjectDraft({ name: "P", description: "", progress: "40" })).toEqual({});
  });

  it("story: same shape as project", () => {
    expect(
      validateStoryDraft({ name: "S", description: "", progress: "0" }),
    ).toEqual({});
    expect(validateStoryDraft({ name: "S", description: "", progress: "200" }).progress)
      .toBe("Enter a whole number between 0 and 100.");
  });

  it("team: name + description only", () => {
    expect(validateTeamDraft({ name: "T", description: "" })).toEqual({});
    expect(validateTeamDraft({ name: "T", description: "a".repeat(301) }).description)
      .toBe("Keep the description under 300 characters.");
  });

  it("member: teams are optional (D6), name still validated", () => {
    const errors = validateMemberDraft({ name: "M", teamIds: [], capacityHoursPerDay: "8" });
    expect(errors).toEqual({});
    expect(validateMemberDraft({ name: "", teamIds: [], capacityHoursPerDay: "8" }).name).toBe(
      "A name is required.",
    );
    expect(validateMemberDraft({ name: "M", teamIds: ["team-x"], capacityHoursPerDay: "8" })).toEqual(
      {},
    );
  });

  it("member: capacity per day must be a number of hours in (0, 24] (wire v1.3)", () => {
    const valid = (capacity: string) =>
      validateMemberDraft({ name: "M", teamIds: [], capacityHoursPerDay: capacity });
    expect(valid("8")).toEqual({});
    expect(valid("7.5")).toEqual({});
    expect(valid("24")).toEqual({});
    expect(valid("0").capacityHoursPerDay).toBe("Enter hours per day between 0 and 24.");
    expect(valid("-2").capacityHoursPerDay).toBe("Enter hours per day between 0 and 24.");
    expect(valid("24.5").capacityHoursPerDay).toBe("Enter hours per day between 0 and 24.");
    expect(valid("").capacityHoursPerDay).toBe("Enter hours per day between 0 and 24.");
    expect(valid("abc").capacityHoursPerDay).toBe("Enter hours per day between 0 and 24.");
  });

  it("estimated effort must be a number of hours > 0 (wire v1.3)", () => {
    expect(validateEffortHours("8")).toBeUndefined();
    expect(validateEffortHours("0.5")).toBeUndefined();
    expect(validateEffortHours("0")).toBe("Enter an estimate in hours (0 < h ≤ 100000).");
    expect(validateEffortHours("-3")).toBe("Enter an estimate in hours (0 < h ≤ 100000).");
    expect(validateEffortHours("")).toBe("Enter an estimate in hours (0 < h ≤ 100000).");
    expect(validateEffortHours("xyz")).toBe("Enter an estimate in hours (0 < h ≤ 100000).");
  });
});
