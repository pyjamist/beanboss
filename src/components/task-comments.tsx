"use client";

import { useState } from "react";
import { relativeTime } from "@/lib/dates";
import { buttonPrimary, iconButton } from "@/lib/styles";
import { useCapabilities } from "@/lib/use-capabilities";
import { DescriptionText } from "./description-text";
import {
  REACTION_EMOJIS,
  type CommentReaction,
  type Member,
  type ReactionEmoji,
  type TaskComment,
} from "@/lib/types";
import { Avatar } from "./avatar";
import { CommentIcon, MoreHorizontalIcon, TrashIcon } from "./icons";
import { Menu } from "./menu";

interface TaskCommentsProps {
  members: Member[];
  /** This task's comments (any order - the section renders newest first). */
  comments: TaskComment[];
  /** Reactions belonging to this task's comments. */
  reactions: CommentReaction[];
  onPost: (body: string, authorId: string) => void;
  /** Argument order matches the shared mutation (commentId, authorId, emoji). */
  onToggleReaction: (commentId: string, authorId: string, emoji: ReactionEmoji) => void;
  onDeleteComment: (commentId: string) => void;
}

/**
 * The Discussion section (E15.2, the modern issue discussion): newest-first
 * comment list with per-comment reaction toggles (one per emoji, counts,
 * the acting member's own marks highlighted) and a per-comment delete menu,
 * plus the "Leave a comment…" composer. Shared by the task context panel
 * (320px) and the task definition page. All writes go through the shared
 * mutation path - posting, toggling, and deleting re-apply the server's
 * snapshot, so every open client converges via SSE.
 *
 * E39.7: the acting member is the SIGNED-IN member. The pre-auth composer had
 * no current-user concept and let you pick any Member as the author (defaulting
 * to the task's assignee); with a session that is impersonation - the service
 * accepts whatever `author_id` the client sends - so the picker is gone and the
 * author comes from the auth slice. Deletion follows §6: Manager any comment,
 * a Developer only their own (the menu is not rendered when the rule says no).
 */
export function TaskComments({
  members,
  comments,
  reactions,
  onPost,
  onToggleReaction,
  onDeleteComment,
}: TaskCommentsProps) {
  const [body, setBody] = useState("");
  const caps = useCapabilities();
  // The author is derived, never chosen: the signed-in Member (null only in
  // the unreachable pre-gate state, where the composer disables itself).
  const authorId = caps.myMemberId ?? "";

  const authorName = (id: string | null) =>
    id ? members.find((member) => member.id === id)?.name : undefined;

  const post = () => {
    const trimmed = body.trim();
    if (trimmed.length === 0 || authorId === "") return;
    onPost(trimmed, authorId);
    setBody("");
  };

  const sorted = [...comments].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <div>
      <h3 className="mb-1.5 flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.075em] text-tx4">
        <CommentIcon className="h-3.5 w-3.5" />
        Discussion
        <span className="font-mono tabular-nums">({comments.length})</span>
      </h3>

      {sorted.length > 0 ? (
        <ul className="flex flex-col">
          {sorted.map((comment) => {
            const author = authorName(comment.authorId);
            const commentReactions = reactions.filter((r) => r.commentId === comment.id);
            return (
              <li key={comment.id} className="py-2.5">
                <div className="flex items-center gap-2">
                  <Avatar name={author ?? "Former member"} size="sm" />
                  <span className="min-w-0 truncate text-[12px] font-medium text-tx1">
                    {author ?? "Former member"}
                  </span>
                  <span
                    className="shrink-0 font-mono text-[11px] tabular-nums text-tx3"
                    title={comment.createdAt}
                  >
                    {relativeTime(comment.createdAt)}
                  </span>
                  {/* E39.7 §6: changing or deleting a comment is Manager-any /
                      Developer-own-only - the menu is not rendered at all when
                      the rule refuses (backend/authz.py `require_comment_write`). */}
                  {caps.writeComment(comment) ? (
                    <div className="ml-auto">
                      <Menu
                        buttonLabel={`Comment options (${author ?? "Former member"})`}
                        buttonTitle="Comment options"
                        buttonClassName={iconButton}
                        align="end"
                        panelClassName="w-40"
                        button={<MoreHorizontalIcon className="h-4 w-4" />}
                        options={[
                          {
                            label: "Delete comment",
                            icon: <TrashIcon className="h-3.5 w-3.5" />,
                            onSelect: () => onDeleteComment(comment.id),
                          },
                        ]}
                      />
                    </div>
                  ) : (
                    <span className="ml-auto" />
                  )}
                </div>
                <DescriptionText text={comment.body} className="mt-1.5" />
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {REACTION_EMOJIS.map((emoji) => {
                    const count = commentReactions.filter((r) => r.emoji === emoji).length;
                    const active = commentReactions.some(
                      (r) => r.emoji === emoji && r.authorId === authorId,
                    );
                    return (
                      <button
                        key={emoji}
                        type="button"
                        aria-pressed={active}
                        aria-label={`${active ? "Remove" : "Add"} ${emoji} reaction${
                          count > 0 ? ` (${count})` : ""
                        }`}
                        title={active ? "Remove your reaction" : "React"}
                        onClick={() => {
                          if (authorId !== "") onToggleReaction(comment.id, authorId, emoji);
                        }}
                        className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] leading-none transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          active ? "bg-accent/10" : "text-tx3 hover:bg-surface-hover"
                        }`}
                      >
                        <span aria-hidden="true">{emoji}</span>
                        {count > 0 ? (
                          <span
                            className={`text-[10px] tabular-nums ${active ? "text-tx1" : "text-tx3"}`}
                          >
                            {count}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {/* Composer: the acting-member pill (defaults to the assignee) + the
          primary action. ⌘/Ctrl+↵ posts. */}
      <div className="mt-2 rounded-lg border border-hairline bg-surface/40 p-2.5 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/40">
        <textarea
          aria-label="Leave a comment"
          rows={2}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              post();
            }
          }}
          placeholder="Leave a comment…"
          className="w-full resize-y border-0 bg-transparent text-[12px] leading-[18px] text-tx1 outline-none placeholder:text-tx4"
        />
        <div className="mt-1 flex items-center gap-2">
          {/* E39.7: the author is the signed-in Member, so this is an identity
              display, not a control - the pre-auth "pick anyone" menu is gone
              (posting as another Member would be impersonation the service
              cannot detect). */}
          <span
            className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] text-tx2"
            title={authorName(authorId) ?? undefined}
            // The acting member, pinned for the probes (the same convention as
            // `data-task-id` / `data-member-id`): the author is derived from the
            // session, so a harness can prove it is the signed-in Member and not
            // somebody else's.
            data-comment-author={authorId}
          >
            <Avatar name={authorName(authorId) ?? "—"} size="sm" />
            <span className="max-w-[110px] truncate">
              {authorName(authorId) ?? "Former member"}
            </span>
          </span>
          <div className="ml-auto">
            <button
              type="button"
              className={buttonPrimary}
              disabled={body.trim().length === 0 || authorId === ""}
              onClick={post}
            >
              Comment
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}