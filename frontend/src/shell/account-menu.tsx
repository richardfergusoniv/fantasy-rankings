import { Loader2, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "../Auth";
import { authErrorMessage } from "../lib/auth-error-message";
import { getAccessToken, supabase } from "../supabase";

const SUPPORT_EMAIL = "richard.ferguson.iv@gmail.com";

/** Remove this account's Sleeper link; the app then shows the Connect Sleeper screen. */
async function unlinkSleeper(refreshConnection: () => Promise<void>): Promise<void> {
  const token = await getAccessToken();
  if (!token) throw new Error("You are signed out. Sign in again.");
  let res: Response;
  try {
    res = await fetch("/api/user", {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error("Fantasy Rankings couldn’t be reached. Check your connection, then try again.");
  }
  if (!res.ok) throw new Error("The Sleeper account could not be unlinked. Try again in a moment.");
  await refreshConnection();
}

/**
 * For a screen with nothing else on it (no leagues this season): which Sleeper
 * account is linked, and a way to link a different one. Nothing is on screen
 * to lose here, so the switch needs no confirm step.
 */
export function LinkedSleeperAccount() {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!auth || !supabase) return null;
  const { connection, refreshConnection } = auth;

  async function onSwitch() {
    setBusy(true);
    setError(null);
    try {
      await unlinkSleeper(refreshConnection);
    } catch (err) {
      setError(authErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <p>
        Linked as <span translate="no">@{connection.sleeperUsername}</span>. Wrong account?
      </p>
      <Button type="button" variant="outline" onClick={() => void onSwitch()} disabled={busy} aria-busy={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        Switch <span translate="no">Sleeper</span> account
      </Button>
      {/* Important: the empty screen's own paragraph colour would otherwise win. */}
      {error ? <p role="alert" className="text-sm text-[var(--danger-text)]!">{error}</p> : null}
    </div>
  );
}

/** Account menu for the connected app: sign out, password reset, Sleeper link. */
export function AccountMenu() {
  const auth = useAuth();
  if (!auth || !supabase) return null;
  return <AccountMenuDialog email={auth.email} connection={auth.connection} refreshConnection={auth.refreshConnection} signOut={auth.signOut} />;
}

function AccountMenuDialog({
  email,
  connection,
  refreshConnection,
  signOut,
}: {
  email: string;
  connection: { sleeperUserId: string; sleeperUsername: string };
  refreshConnection: () => Promise<void>;
  signOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"reset" | "unlink" | null>(null);
  // Switching unlinks the account, so it asks first.
  const [confirmingSwitch, setConfirmingSwitch] = useState(false);
  const switchButtonRef = useRef<HTMLButtonElement>(null);
  const cancelSwitchRef = useRef<HTMLButtonElement>(null);
  const confirmWasOpen = useRef(false);

  // Keep focus with the step on screen: on Cancel when the question appears,
  // back on the button that asked when it is dismissed.
  useEffect(() => {
    if (confirmingSwitch) cancelSwitchRef.current?.focus();
    else if (confirmWasOpen.current) switchButtonRef.current?.focus();
    confirmWasOpen.current = confirmingSwitch;
  }, [confirmingSwitch]);

  async function onResetPassword() {
    if (!supabase || !email) return;
    setBusy("reset");
    setNotice(null);
    setError(null);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin,
      });
      if (resetError) throw resetError;
      setNotice("Check your email for a password reset link.");
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function onSwitchAccount() {
    setBusy("unlink");
    setNotice(null);
    setError(null);
    try {
      await unlinkSleeper(refreshConnection);
      setOpen(false);
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <button
        type="button"
        className="account-button"
        onClick={() => {
          setNotice(null);
          setError(null);
          setConfirmingSwitch(false);
          confirmWasOpen.current = false;
          setOpen(true);
        }}
        aria-label="Account"
        title="Account"
      >
        <UserRound className="size-[18px]" aria-hidden="true" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="account-dialog" aria-describedby="account-description">
          <DialogCloseButton label="Close account menu" />
          <DialogHeader className="pr-8">
            <DialogTitle>Account</DialogTitle>
            <DialogDescription id="account-description">
              Signed in as {email}. Linked to <span translate="no">Sleeper</span> as {connection.sleeperUsername}.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            {error ? <p role="alert" className="text-sm text-[var(--danger-text)]">{error}</p> : null}
            {/* Always mounted so a notice that arrives later is announced; out of the layout while empty. */}
            <div role="status" className={notice ? "text-sm text-[var(--stat-strength-readable)]" : "sr-only"}>{notice}</div>
            {confirmingSwitch ? (
              <div role="group" aria-labelledby="switch-sleeper-question" className="flex flex-col gap-2">
                <p id="switch-sleeper-question" className="text-sm font-semibold">
                  Unlink <span translate="no">@{connection.sleeperUsername}</span>?
                </p>
                <p className="text-sm text-muted-foreground">
                  Your leagues will be removed from this app until you connect a <span translate="no">Sleeper</span> username again. Nothing changes on <span translate="no">Sleeper</span> itself.
                </p>
                <Button type="button" onClick={() => void onSwitchAccount()} disabled={busy !== null} aria-busy={busy === "unlink"}>
                  {busy === "unlink" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                  Unlink and switch
                </Button>
                <Button ref={cancelSwitchRef} type="button" variant="outline" onClick={() => setConfirmingSwitch(false)} disabled={busy !== null}>
                  Cancel
                </Button>
              </div>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => void onResetPassword()} disabled={busy !== null} aria-busy={busy === "reset"}>
                  {busy === "reset" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                  Email me a password reset
                </Button>
                <Button
                  ref={switchButtonRef}
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setNotice(null);
                    setError(null);
                    setConfirmingSwitch(true);
                  }}
                  disabled={busy !== null}
                >
                  Switch <span translate="no">Sleeper</span> account
                </Button>
                <Button type="button" variant="outline" onClick={signOut} disabled={busy !== null}>
                  Sign out
                </Button>
                <Button type="button" variant="link" asChild>
                  <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Fantasy Rankings account help")}`}>
                    Contact support or delete account
                  </a>
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
