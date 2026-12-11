/**
 * Deterministic muted tints for member initials chips (PV 5.2): drawn from
 * the semantic token set so both themes stay coherent - identity hues,
 * never status semantics.
 */
const AVATAR_COLORS = [
  "bg-accent/15 text-accent",
  "bg-info/15 text-info",
  "bg-status-done/15 text-status-done",
  "bg-status-paused/15 text-status-paused",
  "bg-danger/15 text-danger",
  "bg-tx3/25 text-tx2",
];

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const last = parts.length > 1 ? parts[parts.length - 1][0] : "";
  return (first + last).toUpperCase();
}

function colorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 997;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/**
 * Deterministic muted tint for an entity (PV 5.2): the same identity palette
 * as the avatars, so project/story chips and member avatars never clash.
 * E5.2: shared by the entity list rows' 24px chips.
 */
export function entityTint(name: string): string {
  return colorFor(name);
}

/** Small circular initials badge identifying a task member. */
export function Avatar({ name, size = "sm" }: { name: string; size?: "xs" | "sm" | "md" }) {
  const sizeClass =
    size === "md" ? "h-8 w-8 text-[11px]" : size === "xs" ? "h-4 w-4 text-[10px]" : "h-6 w-6 text-[10px]";
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full font-semibold ${sizeClass} ${colorFor(name)}`}
    >
      {initialsOf(name)}
    </span>
  );
}