"use client";

import type { ReactNode } from "react";

import type { ConnectionState } from "@/lib/store";
import type { useWorkspaceMutations } from "@/lib/use-workspace-mutations";
import { ConfirmDialog } from "./confirm-dialog";
import { Toast, ToastHost } from "./toast";

type Mutations = ReturnType<typeof useWorkspaceMutations>;

/**
 * The overlay layer (E1.1, reworked in E6.1): the confirm dialog and the
 * toast stack. E6.1 removed the top-center service banner and the
 * bottom-center notice bar - both live in the bottom-right ToastHost now.
 * The waiting toast carries the same `service.detail` string
 * ("Waiting for the BeanBoss service…", bootstrap-check contract #23) and
 * the `npm run dev:api` hint; it is state-driven, so it persists while the
 * service is down and disappears exactly when the snapshot lands. (The
 * task definition page moved into the shell in the E11.1 follow-up: it
 * keeps the sidebar/topbar visible and aligns with the other views' main
 * region.)
 */
export function OverlayLayer({
  service,
  mutations,
}: {
  service: ConnectionState;
  mutations: Mutations;
}) {
  const toasts: ReactNode[] = [];
  if (service.status === "connecting") {
    toasts.push(
      <Toast
        key="waiting"
        variant="waiting"
        message={service.detail}
        detail={
          <>
            Start the API with <code className="rounded bg-surface-hover px-1 py-0.5 text-[11px]">npm run dev:api</code> —
            the board fills in automatically.
          </>
        }
      />,
    );
  }
  if (mutations.notice) {
    toasts.push(
      <Toast
        key="notice"
        variant={mutations.notice.variant}
        message={mutations.notice.message}
        onDismiss={mutations.dismissNotice}
      />,
    );
  }
  return (
    <>
      {mutations.confirmState ? (
        <ConfirmDialog
          title={mutations.confirmState.title}
          message={mutations.confirmState.message}
          confirmLabel={mutations.confirmState.confirmLabel}
          onConfirm={mutations.confirmState.onConfirm}
          onClose={mutations.closeConfirm}
        />
      ) : null}
      <ToastHost toasts={toasts} />
    </>
  );
}