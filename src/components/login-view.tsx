"use client";

/**
 * The auth surfaces (User Login epic, task E39.7; docs/auth/FRONTEND.md §1-§2).
 *
 * Three full-screen states the shell swaps between, all rendered INSTEAD of
 * the workspace (no sidebar, no topbar - FRONTEND.md §1):
 *
 * - `AuthBootScreen` - the hydration-safe skeleton while `GET /auth/me` is in
 *   flight (and, with a notice, when the service cannot be reached: a user is
 *   never asked to sign in to an API that is down).
 * - `LoginView` (default) - sign in, plus the two-step forgot/reset flow as
 *   client-side steps (no route). The reset code is log-delivered (decision
 *   D2), so step 2 tells the user to ask their service operator for it.
 * - `NoWorkspaceAccessScreen` - authenticated with no memberships (§7's 403
 *   `no_workspace_membership`): the UI never shows a false-zero workspace.
 *
 * Visual language: the existing primitives only (`fieldClass`, `buttonPrimary`,
 * `labelClass`, `errorTextClass`, the hairline card) and the BeanBoss mark from
 * the sidebar header. Nothing here invents a token.
 */
import { useEffect, useRef, useState } from "react";

import { ApiError, api } from "@/lib/api";
import { createWorkspace, signIn } from "@/lib/auth";
import {
  buttonPrimary,
  buttonSecondary,
  errorTextClass,
  fieldClass,
  fieldInvalidClass,
  labelClass,
} from "@/lib/styles";

/** The log-mode delivery message (decision D2): this deployment has no mail
 *  channel, so the service logs the code for the operator. */
const LOG_MODE_MESSAGE =
  "If that login exists, a reset code was generated — ask your service operator for it (the service logs it).";
const RESET_SUCCESS_MESSAGE = "Password updated — sign in.";
const PASSWORD_HINT = "At least 8 characters.";
const PASSWORD_MIN = 8;

type Step = "login" | "request" | "reset" | "bootstrap";

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface p-6">
      <div className="w-full max-w-sm rounded-lg border border-hairline bg-surface p-6 shadow-board">
        {children}
      </div>
    </div>
  );
}

function Mark() {
  return (
    <div className="mb-4 flex items-center gap-3">
      {/* The same mark the sidebar header uses (a plain <img>, matching it -
          no next/image optimizer in this app). */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/beanboss-mark.png"
        alt=""
        aria-hidden="true"
        className="h-10 w-10 shrink-0 rounded-xl"
      />
      <span className="text-[15px] font-bold text-tx1">BeanBoss</span>
    </div>
  );
}

/** The boot state: quiet, and honest about why when the service is down. */
export function AuthBootScreen({ notice }: { notice?: string | null }) {
  return (
    <Card>
      <Mark />
      <p className="text-[12px] text-tx2" role="status" aria-live="polite">
        {notice ?? "Checking your session…"}
      </p>
      {notice ? <p className={`mt-3 ${errorTextClass}`}>{notice}</p> : null}
    </Card>
  );
}

/** Authenticated, but a Member of no workspace (DESIGN.md §7). */
export function NoWorkspaceAccessScreen({ onSignOut }: { onSignOut: () => void }) {
  return (
    <Card>
      <Mark />
      <h1 className="mb-1 text-[14px] font-semibold text-tx1">No workspace access</h1>
      <p className="text-[12px] leading-relaxed text-tx2">
        Your account is signed in but is not a member of any workspace, so there
        is nothing to show. Ask a Manager to add you as a member.
      </p>
      <button type="button" onClick={onSignOut} className={`mt-4 ${buttonSecondary}`}>
        Sign out
      </button>
    </Card>
  );
}

export default function LoginView({ serverNotice }: { serverNotice?: string | null }) {
  const [step, setStep] = useState<Step>("login");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const loginInput = useRef<HTMLInputElement>(null);

  // A fresh install has no accounts at all (migration 0016 emptied the seeded
  // workspace), so "Sign in" is a dead end - there is nothing to sign in with.
  // Probe once on mount and offer the first-run form instead. A failed probe
  // leaves the sign-in form alone: the service may simply still be starting.
  useEffect(() => {
    let cancelled = false;
    api.getBootstrapStatus()
      .then((status) => {
        if (!cancelled && status.available) setStep("bootstrap");
      })
      .catch(() => {
        /* unreachable, or already provisioned: stay on sign in */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The field auto-focuses on mount and on every step change (the
  // task-definition focus precedent, FRONTEND.md §2).
  useEffect(() => {
    loginInput.current?.focus();
  }, [step]);

  function messageOf(err: unknown): string {
    return err instanceof ApiError ? err.message : "Something went wrong.";
  }

  async function submitLogin(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const state = await signIn(login, password);
    setBusy(false);
    // signIn never throws: the slice carries the outcome, and on failure the
    // server's generic string is what the user sees (nothing enumerates).
    if (state.status !== "authed") setError(state.notice ?? "Could not sign in.");
  }

  async function submitRequest(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Always 200 - the response says nothing about whether the login exists.
      await api.forgotPassword(login);
      setNotice(LOG_MODE_MESSAGE);
      setStep("reset");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitReset(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await api.resetPassword(login, code, newPassword);
      setPassword("");
      setCode("");
      setNewPassword("");
      setConfirmPassword("");
      setNotice(RESET_SUCCESS_MESSAGE);
      setStep("login");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitBootstrap(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (newPassword !== confirmPassword) {
      setError("The two passwords do not match.");
      return;
    }
    if (newPassword.length < PASSWORD_MIN) {
      setError(PASSWORD_HINT);
      return;
    }
    setBusy(true);
    const state = await createWorkspace(login, displayName, newPassword);
    setBusy(false);
    // createWorkspace never throws: the slice carries the outcome. Anything
    // other than authed means the bootstrap was already consumed (a 409 from a
    // second browser racing the form), so fall back to sign in and say why.
    if (state.status !== "authed") {
      setNewPassword("");
      setConfirmPassword("");
      setStep("login");
      setError(state.notice ?? "Could not create the workspace.");
    }
  }

  const shown = error ?? (step === "login" ? (serverNotice ?? null) : null);

  return (
    <Card>
      <Mark />
      {step === "login" && (
        <>
          <h1 className="mb-4 text-[14px] font-semibold text-tx1">Sign in</h1>
          <form onSubmit={submitLogin}>
            <div className="mb-3">
              <label className={labelClass} htmlFor="login-input">
                Login
              </label>
              <input
                id="login-input"
                ref={loginInput}
                className={fieldClass}
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="firstname.lastname"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="password-input">
                Password
              </label>
              <input
                id="password-input"
                type="password"
                className={fieldClass}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
            </div>
            {shown !== null && (
              <p className={`mb-3 ${errorTextClass}`} role="alert">
                {shown}
              </p>
            )}
            {notice !== null && (
              <p className="mb-3 text-[11px] text-tx2" role="status">
                {notice}
              </p>
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="submit"
                className={buttonPrimary}
                disabled={busy || login.length === 0 || password.length === 0}
              >
                {busy ? "Signing in…" : "Sign in"}
              </button>
              <button
                type="button"
                className="text-[11px] text-tx2 underline-offset-2 hover:text-tx1 hover:underline"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setStep("request");
                }}
              >
                Forgot password?
              </button>
            </div>
          </form>
        </>
      )}
      {step === "bootstrap" && (
        <>
          <h1 className="mb-1 text-[14px] font-semibold text-tx1">
            Create your workspace
          </h1>
          <p className="mb-4 text-[11px] text-tx2">
            This install is empty. The first account you create becomes the
            Manager and signs you in.
          </p>
          <form onSubmit={submitBootstrap}>
            <div className="mb-3">
              <label className={labelClass} htmlFor="bootstrap-name-input">
                Your name
              </label>
              <input
                id="bootstrap-name-input"
                ref={loginInput}
                className={fieldClass}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Ada Lovelace"
                autoComplete="name"
                required
              />
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="bootstrap-login-input">
                Login
              </label>
              <input
                id="bootstrap-login-input"
                className={fieldClass}
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="firstname.lastname"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="bootstrap-password-input">
                Password
              </label>
              <input
                id="bootstrap-password-input"
                type="password"
                className={fieldClass}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
              <p className="mt-1 text-[11px] text-tx2">{PASSWORD_HINT}</p>
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="bootstrap-confirm-input">
                Confirm password
              </label>
              <input
                id="bootstrap-confirm-input"
                type="password"
                className={fieldClass}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
            {shown !== null && (
              <p className={`mb-3 ${errorTextClass}`} role="alert">
                {shown}
              </p>
            )}
            <button
              type="submit"
              className={buttonPrimary}
              disabled={
                busy ||
                displayName.length === 0 ||
                login.length === 0 ||
                newPassword.length === 0 ||
                confirmPassword.length === 0
              }
            >
              {busy ? "Creating…" : "Create workspace"}
            </button>
          </form>
        </>
      )}
      {step === "request" && (
        <>
          <h1 className="mb-1 text-[14px] font-semibold text-tx1">Reset your password</h1>
          <p className="mb-4 text-[11px] text-tx3">
            Enter your login and the service will generate a reset code.
          </p>
          <form onSubmit={submitRequest}>
            <div className="mb-3">
              <label className={labelClass} htmlFor="request-login">
                Login
              </label>
              <input
                id="request-login"
                ref={loginInput}
                className={fieldClass}
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="firstname.lastname"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </div>
            {error !== null && (
              <p className={`mb-3 ${errorTextClass}`} role="alert">
                {error}
              </p>
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="submit"
                className={buttonPrimary}
                disabled={busy || login.length === 0}
              >
                {busy ? "Sending…" : "Send reset code"}
              </button>
              <button
                type="button"
                className="text-[11px] text-tx2 underline-offset-2 hover:text-tx1 hover:underline"
                onClick={() => {
                  setError(null);
                  setStep("login");
                }}
              >
                Back to sign in
              </button>
            </div>
          </form>
        </>
      )}

      {step === "reset" && (
        <>
          <h1 className="mb-1 text-[14px] font-semibold text-tx1">Enter your reset code</h1>
          <p className="mb-4 text-[11px] leading-relaxed text-tx3">{LOG_MODE_MESSAGE}</p>
          <form onSubmit={submitReset}>
            <div className="mb-3">
              <span className={labelClass}>Login</span>
              <p className={`${fieldClass} truncate`} aria-label="Login">{login}</p>
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="reset-code">
                Reset code
              </label>
              <input
                id="reset-code"
                ref={loginInput}
                className={fieldClass}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="6 digits"
                autoComplete="one-time-code"
                required
              />
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="reset-password">
                New password
              </label>
              <input
                id="reset-password"
                type="password"
                className={fieldClass}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                aria-describedby="reset-password-hint"
                required
              />
              <p id="reset-password-hint" className="mt-1 text-[11px] text-tx4">
                {PASSWORD_HINT}
              </p>
            </div>
            <div className="mb-3">
              <label className={labelClass} htmlFor="reset-confirm">
                Confirm password
              </label>
              <input
                id="reset-confirm"
                type="password"
                className={`${fieldClass}${
                  confirmPassword.length > 0 && confirmPassword !== newPassword
                    ? ` ${fieldInvalidClass}`
                    : ""
                }`}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
            {error !== null && (
              <p className={`mb-3 ${errorTextClass}`} role="alert">
                {error}
              </p>
            )}
            <div className="flex items-center justify-between gap-2">
              <button
                type="submit"
                className={buttonPrimary}
                disabled={
                  busy ||
                  code.length === 0 ||
                  newPassword.length < PASSWORD_MIN ||
                  confirmPassword.length === 0
                }
              >
                {busy ? "Updating…" : "Update password"}
              </button>
              <button
                type="button"
                className={buttonSecondary}
                onClick={() => {
                  setError(null);
                  setStep("login");
                }}
              >
                Back
              </button>
            </div>
          </form>
        </>
      )}
    </Card>
  );
}