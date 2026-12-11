/**
 * Row-cursor helpers for keyboard navigation (E7.2, ARCH section 6).
 *
 * Pure and unit-tested: `j`/`ArrowDown` advance, `k`/`ArrowUp` retreat, both
 * wrapping at the ends. A negative `current` means "no selection" (or the
 * selection was filtered out) and the start position is deterministic:
 * j from the first row, k from the last. An empty list yields -1.
 */

/** Index after a forward (j / ArrowDown) move; wraps at the end. */
export function nextNavIndex(current: number, length: number): number {
  if (length === 0) return -1;
  if (current < 0) return 0;
  return (current + 1) % length;
}

/** Index after a backward (k / ArrowUp) move; wraps at the start. */
export function prevNavIndex(current: number, length: number): number {
  if (length === 0) return -1;
  if (current < 0) return length - 1;
  return (current - 1 + length) % length;
}
