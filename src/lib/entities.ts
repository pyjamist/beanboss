// Shared draft validation for the entity-definition page (E18.1; absorbs debt
// D2 - the Field/validation seam the four legacy modal forms each duplicated).
// Every string is the verbatim one the legacy forms (project/story/team/
// owner-form.tsx, deleted in E18.1) displayed, so behavior is byte-identical
// - except the member form's dropped team requirement (wire v1.4, D6: a
// Member may have no team) and the task form's dropped assignee requirement
// (wire v1.4, D5: the assignee is optional - Unassigned).

export const ENTITY_NAME_MAX = 80;
export const ENTITY_DESCRIPTION_MAX = 300;

export interface NameDescriptionErrors {
  name?: string;
  description?: string;
}

export interface ProjectDraftErrors extends NameDescriptionErrors {
  progress?: string;
}

export interface MemberDraftErrors {
  name?: string;
  capacityHoursPerDay?: string;
}

export function validateNameDescription(
  name: string,
  description: string,
): NameDescriptionErrors {
  const errors: NameDescriptionErrors = {};
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    errors.name = "A name is required.";
  } else if (trimmed.length > ENTITY_NAME_MAX) {
    errors.name = `Keep the name under ${ENTITY_NAME_MAX} characters.`;
  }
  if (description.length > ENTITY_DESCRIPTION_MAX) {
    errors.description = `Keep the description under ${ENTITY_DESCRIPTION_MAX} characters.`;
  }
  return errors;
}

/** Progress is a whole number 0–100 (wire: ge=0, le=100 int). */
export function validateProgress(progress: string): string | undefined {
  if (progress.trim() === "" || !Number.isInteger(Number(progress)) ||
    Number(progress) < 0 || Number(progress) > 100) {
    return "Enter a whole number between 0 and 100.";
  }
  return undefined;
}

export function validateProjectDraft(draft: {
  name: string;
  description: string;
  progress: string;
}): ProjectDraftErrors {
  return {
    ...validateNameDescription(draft.name, draft.description),
    ...(validateProgress(draft.progress)
      ? { progress: validateProgress(draft.progress) }
      : {}),
  };
}

export function validateStoryDraft(draft: {
  name: string;
  description: string;
  progress: string;
}): ProjectDraftErrors {
  return validateProjectDraft(draft);
}

export function validateTeamDraft(draft: {
  name: string;
  description: string;
}): NameDescriptionErrors {
  return validateNameDescription(draft.name, draft.description);
}

/**
 * Member draft validation (wire v1.4 - the owner-form rules renamed).
 * Name required (the shared entity rule); the teams multi-select is
 * OPTIONAL (D6/flagged #1: a Member may have no team - "No team" is a
 * first-class state, so there is no team error any more); capacity > 0.
 */
export function validateMemberDraft(draft: {
  name: string;
  teamIds: string[];
  /** Effective working hours per day (wire v1.3); string form from the input. */
  capacityHoursPerDay: string;
}): MemberDraftErrors {
  const errors: MemberDraftErrors = {
    ...validateNameDescription(draft.name, ""),
  };
  const capacityError = validateCapacityHours(draft.capacityHoursPerDay);
  if (capacityError) errors.capacityHoursPerDay = capacityError;
  return errors;
}

/**
 * Capacity per day (wire v1.3): a number of hours > 0 and <= 24 (a day has
 * 24h). Fractional values allowed (e.g. 7.5).
 */
export function validateCapacityHours(value: string): string | undefined {
  const trimmed = value.trim();
  const n = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(n) || n <= 0 || n > 24) {
    return "Enter hours per day between 0 and 24.";
  }
  return undefined;
}

/**
 * Estimated effort (wire v1.3): a number of hours > 0 (fractional allowed).
 * The wire cap (100000h) is never hit from the form; the guard stays anyway.
 */
export function validateEffortHours(value: string): string | undefined {
  const trimmed = value.trim();
  const n = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(n) || n <= 0 || n > 100000) {
    return "Enter an estimate in hours (0 < h ≤ 100000).";
  }
  return undefined;
}
