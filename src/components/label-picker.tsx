"use client";

import { useMemo, useState } from "react";
import { nextLabelColor } from "@/lib/labels";
import type { Label } from "@/lib/types";
import { PlusIcon, TagIcon, TrashIcon } from "./icons";
import { Menu } from "./menu";

interface LabelPickerProps {
  labels: Label[];
  /** Ids of the labels currently assigned (checked in the menu). */
  assignedIds: string[];
  /** Toggle an assignment - the parent decides draft vs immediate semantics. */
  onToggle: (labelId: string) => void;
  /** Create-on-the-fly; resolves to the new label id (null on failure/dup). */
  onCreate: (name: string, color: string) => Promise<string | null>;
  /** Delete a label entity (unlinks every task; the parent confirms as needed). */
  onDelete: (label: Label) => void;
  /**
   * Whether the picker offers label-entity deletion (§6: Manager-only). When
   * false the per-row trash buttons are not rendered - assigning labels stays
   * available (open to both roles on a task the session may edit).
   */
  canDelete?: boolean;
  ariaLabel?: string;
  className?: string;
  /**
   * Borderless value-style trigger for property rows (the context panel):
   * reads as the row's value, not a control box.
   */
  ghost?: boolean;
  /** Full replacement for the trigger classes (e.g. the quick-create pill row). */
  buttonClassName?: string;
}

/**
 * The label picker (E12.2): a quiet trigger (tag icon + count) opening a
 * multi-toggle menu of the workspace's labels (alphabetical, dot + name,
 * checked when assigned, delete on hover) plus an inline "New label…" create
 * form with a deterministic palette color.
 */
export function LabelPicker({
  labels,
  assignedIds,
  onToggle,
  onCreate,
  onDelete,
  canDelete = true,
  ariaLabel = "Labels",
  className = "",
  ghost = false,
  buttonClassName,
}: LabelPickerProps) {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState("");

  const sorted = useMemo(
    () => [...labels].sort((a, b) => a.name.localeCompare(b.name)),
    [labels],
  );
  const suggested = useMemo(
    () => nextLabelColor(labels, draft.trim() || "label"),
    [labels, draft],
  );
  const assignedCount = assignedIds.length;

  const finishCreate = async () => {
    const name = draft.trim();
    if (name === "") return;
    const id = await onCreate(name, suggested);
    if (id !== null) {
      // The snapshot is already refreshed by the create mutation, so the new
      // label is assignable in the same gesture.
      onToggle(id);
      setDraft("");
      setCreating(false);
    }
  };

  return (
    <Menu
      buttonLabel={ariaLabel}
      buttonClassName={
        buttonClassName ??
        (ghost
          ? `inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] text-tx3 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${className}`
          : `inline-flex items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 py-1.5 text-[11px] text-tx2 transition-colors hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${className}`)
      }
      panelClassName="w-60"
      button={
        <>
          <TagIcon className="h-3.5 w-3.5 text-tx3" />
          {ghost && assignedCount === 0 ? (
            "Add"
          ) : (
            <>
              Label{assignedCount > 0 ? `s` : ""}
              {assignedCount > 0 ? (
                <span className="tabular rounded bg-surface-hover px-1.5 text-[10px] leading-4 text-tx2">
                  {assignedCount}
                </span>
              ) : null}
            </>
          )}
        </>
      }
      options={sorted.map((label) => ({
        label: label.name,
        icon: (
          <span
            aria-hidden
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: label.color }}
          />
        ),
        checked: assignedIds.includes(label.id),
        keepOpen: true,
        onSelect: () => onToggle(label.id),
        // E39.7 §6: label-entity deletion is Manager-only - the hover trash
        // is not rendered for anyone else (assigning stays open to both).
        detail: canDelete ? (
          <button
            type="button"
            aria-label={`Delete label ${label.name}`}
            title={`Delete label ${label.name}`}
            onClick={(event) => {
              event.stopPropagation();
              onDelete(label);
            }}
            className="flex h-4 w-4 items-center justify-center rounded text-tx4 opacity-0 transition-opacity hover:text-tx1 group-hover:opacity-100"
          >
            <TrashIcon className="h-3 w-3" />
          </button>
        ) : undefined,
      }))}
      footer={
        creating ? (
          <div className="flex items-center gap-1.5 px-2 pb-1 pt-1.5">
            <span
              aria-hidden
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: suggested }}
            />
            <input
              autoFocus
              value={draft}
              maxLength={24}
              aria-label="New label name"
              placeholder="Label name…"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void finishCreate();
                }
              }}
              className="min-w-0 flex-1 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-tx1 placeholder:text-tx4 focus:border-accent focus:outline-none"
            />
            <button
              type="button"
              disabled={draft.trim() === ""}
              onClick={() => void finishCreate()}
              className="shrink-0 rounded bg-accent px-2 py-1 text-[11px] font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              Create
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex w-full items-center gap-2 px-2.5 py-1.5 text-[12px] text-tx2 hover:bg-surface-hover hover:text-tx1 focus:outline-none focus-visible:bg-surface-hover"
          >
            <PlusIcon className="h-3.5 w-3.5 text-tx3" />
            New label…
          </button>
        )
      }
    />
  );
}