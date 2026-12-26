import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SkipLink } from "./shared";
import { ThemeToggle } from "./shell/theme-toggle";
import { authErrorMessage, isEmailNotConfirmedError, sleeperConnectErrorMessage } from "./lib/auth-error-message";
import { authUrlErrorMessage } from "./lib/auth-url-error";
import { getAccessToken, initialAuthUrlError, isSupabaseConfigured, supabase, type Session } from "./supabase";
import { BootScreen, hasSavedSignIn } from "./components/boot-screen";
import { identifyPostHogUser, optOutPostHog, resetPostHog } from "./posthog";
import { ViewerIdentityContext, clearPersonalQueries } from "./viewer-scope";

/**
 * Phase 2 auth gate.
 *
 * Flow: signed out → email/password sign-in → connect Sleeper username →
 * app. While Phase 2 data isolation is still rolling out, a signed-in user
 * without a Sleeper connection sees the connect screen; once connected we
 * render the app.
 *
 * If Supabase env vars are not configured (local/preview without auth),
 * the gate renders the app directly so Phase 1 behaviour is preserved.
 */

type SleeperConnection = { sleeperUserId: string; sleeperUsername: string } | null;

type ConnectionState =
  | { status: "loading" }
  | { status: "none" }
  | { status: "connected"; connection: NonNullable<SleeperConnection> }
  | { status: "error" };

type ConnectionResult =
  | { ok: true; connection: SleeperConnection }
  | { ok: false; reason: "unauthorized" | "error" };

async function fetchConnection(): Promise<ConnectionResult> {
  try {
    const token = await getAccessToken();
    if (!token) return { ok: false, reason: "unauthorized" };
    const res = await fetch("/api/user", {
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.status === 401 || res.status === 403) return { ok: false, reason: "unauthorized" };
    if (!res.ok) return { ok: false, reason: "error" };
    const data = (await res.json()) as { connection: SleeperConnection };
    return { ok: true, connection: data.connection };
  } catch {
    return { ok: false, reason: "error" };
  }
}

type AuthContextValue = {
  email: string;
  connection: NonNullable<SleeperConnection>;
  refreshConnection: () => Promise<void>;
  signOut: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Supabase Auth's default minimum password length. The project's own setting
 * is not readable from the browser; raise this if the dashboard value changes.
 */
const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_RULE = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;

/** Seconds before another confirmation email can be asked for (Supabase allows one a minute). */
const RESEND_COOLDOWN_SECONDS = 60;

/** A password box with a 44px show/hide button inside its right edge. */
function PasswordInput({ className, ...props }: Omit<ComponentProps<typeof Input>, "type">) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <Input
        {...props}
        type={visible ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={`pr-11 ${className ?? ""}`}
      />
      <button
        type="button"
        className="absolute right-0 top-0 grid size-11 place-items-center rounded-lg text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-pressed={visible}
        aria-label="Show password"
        title={visible ? "Hide password" : "Show password"}
        onClick={() => setVisible((current) => !current)}
      >
        {visible ? <EyeOff className="size-[18px]" aria-hidden="true" /> : <Eye className="size-[18px]" aria-hidden="true" />}
      </button>
    </div>
  );
}

/** Signed-in account details for the connected app; null outside the auth gate. */
export function useAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function AuthGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [savedSignIn] = useState(hasSavedSignIn);
  const [connState, setConnState] = useState<ConnectionState>({ status: "loading" });
  const [connLoading, setConnLoading] = useState(false);
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  // An expired or already-used email link, read from the URL this page load
  // arrived with. Shown on the sign-in screen until a sign-in succeeds.
  const [linkError, setLinkError] = useState<string | null>(() =>
    initialAuthUrlError ? authUrlErrorMessage(initialAuthUrlError) : null,
  );
  // Generation counter: a connection lookup only applies its result while it
  // is still the latest request, so a slow response from a signed-out session
  // cannot overwrite (or sign out) the session that replaced it.
  const connRequestId = useRef(0);

  const signOut = useCallback(() => {
    localStorage.removeItem("fantasy-rankings-dashboard-v7");
    if (!supabase) return;
    void supabase.auth.signOut();
  }, []);

  const connectedAccountId = connState.status === "connected" ? connState.connection.sleeperUserId : null;
  const viewer = useMemo(
    () => ({
      userId: session?.user.id ?? "local",
      accountId: connectedAccountId,
    }),
    [session?.user.id, connectedAccountId],
  );

  const refreshConnection = useCallback(async () => {
    const requestId = ++connRequestId.current;
    setConnLoading(true);
    try {
      const result = await fetchConnection();
      if (requestId !== connRequestId.current) return;
      if (result.ok) {
        setConnState(
          result.connection
            ? { status: "connected", connection: result.connection }
            : { status: "none" },
        );
      } else if (result.reason === "unauthorized") {
        setAuthNotice("Your session expired. Sign in again.");
        signOut();
      } else {
        setConnState({ status: "error" });
      }
    } finally {
      if (requestId === connRequestId.current) {
        setConnLoading(false);
      }
    }
  }, [signOut]);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }
    let active = true;
    // Supabase also emits SIGNED_IN for the session already in use (e.g. on
    // tab refocus); only a different user should wipe personal queries.
    let viewerUserId: string | null | undefined;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      viewerUserId ??= data.session?.user.id ?? null;
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") {
        const nextUserId = next?.user.id ?? null;
        // Identity changed: drop every per-viewer query so the previous
        // viewer's leagues, news, draft and saved views cannot be read back.
        if (nextUserId !== viewerUserId) void clearPersonalQueries(queryClient);
        viewerUserId = nextUserId;
        queryClient.removeQueries({ queryKey: ["auth-user-id"] });
        queryClient.removeQueries({ queryKey: ["chat-list"] });
        queryClient.removeQueries({ queryKey: ["chat-availability"] });
      }
      if (event === "SIGNED_OUT") {
        setPasswordRecovery(false);
      }
      // The "session expired" notice is for the sign-in that follows it only.
      if (event === "SIGNED_IN") {
        setAuthNotice(null);
        setLinkError(null);
      }
      if (event === "PASSWORD_RECOVERY") {
        setPasswordRecovery(true);
      }
      setSession(next);
      setLoading(false);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  // Keyed by the user, not the session object: Supabase hands over a new
  // session object for the same user on every tab refocus and token refresh,
  // and looking the connection up again would swap the app for the loading
  // screen and remount it.
  const sessionUserId = session?.user.id ?? null;
  useEffect(() => {
    // Invalidate any in-flight lookup from a previous session.
    connRequestId.current += 1;
    if (sessionUserId) {
      setConnState({ status: "loading" });
      void refreshConnection();
    } else {
      setConnState({ status: "none" });
      setConnLoading(false);
    }
  }, [sessionUserId, refreshConnection]);

  // PostHog runs in identified-only mode (project setting): events from
  // anonymous browsers are dropped client-side. Identify as soon as a
  // session exists (Supabase user ID), then re-identify under the Sleeper
  // user ID once connected — PostHog merges the two profiles. Reset on
  // sign-out so the next user on this browser starts clean.
  const connection = connState.status === "connected" ? connState.connection : null;

  useEffect(() => {
    if (connection?.sleeperUserId) {
      identifyPostHogUser(connection.sleeperUserId, connection.sleeperUsername);
    } else if (session) {
      identifyPostHogUser(session.user.id);
    } else if (loading) {
      // The bootstrap has not resolved yet. The SDK restores a persisted
      // opt-in on load, so a previous session's identity could capture
      // during this window; hold capturing off until the session is
      // known. The identify path opts back in first when a session lands.
      optOutPostHog();
    } else {
      // Reset only once the bootstrap has resolved with no session: that
      // is a real sign-out or an already-expired session, and the
      // persisted identity and opt-in from a previous session must not
      // leak into anonymous browsing.
      resetPostHog();
    }
  }, [connection, session, loading]);

  if (!isSupabaseConfigured || !supabase) {
    return <>{children}</>;
  }

  if (loading) {
    // A saved sign-in means the app is what loads next, so show its loading screen. Without one
    // the sign-in page is next: hold the plain background, not a skeleton of the app.
    return savedSignIn ? <BootScreen /> : <div className="min-h-dvh bg-background" role="status" aria-busy="true" aria-label="Loading" />;
  }

  if (passwordRecovery && session) {
    return <UpdatePassword onDone={() => setPasswordRecovery(false)} />;
  }

  if (!session) {
    return <AuthScreen initialNotice={authNotice} initialError={linkError} />;
  }

  // Session exists but the Sleeper connection check has not come back yet
  // (e.g. a cold home-screen launch). Hold the loading screen instead of
  // flashing the connect screen at users who are already connected.
  if (connState.status === "loading") {
    return <BootScreen />;
  }

  // The connection lookup failed (e.g. a backend outage). Show a retryable
  // error instead of pretending the Sleeper link vanished.
  if (connState.status === "error") {
    return <ServiceError onRetry={refreshConnection} onSignOut={signOut} retrying={connLoading} />;
  }

  if (!connection) {
    return (
      <ConnectSleeper
        email={session.user.email ?? ""}
        loading={connLoading}
        onConnected={refreshConnection}
        onSignOut={signOut}
      />
    );
  }

  return (
    <ViewerIdentityContext.Provider value={viewer}>
      <AuthContext.Provider
        value={{
          email: session.user.email ?? "",
          connection,
          refreshConnection,
          signOut,
        }}
      >
        <Fragment key={session.user.id}>{children}</Fragment>
      </AuthContext.Provider>
    </ViewerIdentityContext.Provider>
  );
}

function ServiceError({
  onRetry,
  onSignOut,
  retrying,
}: {
  onRetry: () => Promise<void>;
  onSignOut: () => void;
  retrying: boolean;
}) {
  useEffect(() => {
    document.title = "Something went wrong · Fantasy Rankings";
  }, []);

  return (
    <div role="main" className="relative flex min-h-dvh items-center justify-center bg-background px-4 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="absolute right-2 top-[max(0.5rem,env(safe-area-inset-top))]"><ThemeToggle /></div>
      <Card className="w-full max-w-sm rounded-[var(--radius)] border-[var(--hairline)] py-6 shadow-none">
        <CardHeader>
          <CardTitle className="text-[length:var(--type-display)] font-semibold tracking-[-0.02em]">
            <h1>Something went wrong</h1>
          </CardTitle>
          <CardDescription>
            Fantasy Rankings is having trouble right now. Try again in a moment.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <Button type="button" onClick={() => void onRetry()} disabled={retrying} aria-busy={retrying}>
              {retrying ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              Try again
            </Button>
            <Button type="button" variant="link" onClick={onSignOut}>
              Sign out
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function UpdatePassword({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Which box the error is about; null for an error from the server.
  const [errorField, setErrorField] = useState<"password" | "confirm" | null>(null);
  // Bumped on every failed submit; the error line is keyed by it, so a
  // repeated failure remounts the line and its shake animation replays.
  const [errorCount, setErrorCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    document.title = "New Password · Fantasy Rankings";
    const desktop = window.matchMedia("(pointer: fine) and (min-width: 760px)").matches;
    if (desktop) passwordRef.current?.focus();
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!password || password.length < PASSWORD_MIN_LENGTH) {
      setError(password ? PASSWORD_RULE : "Enter a new password.");
      setErrorField("password");
      setErrorCount((count) => count + 1);
      passwordRef.current?.focus();
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match. Type the same password in both boxes.");
      setErrorField("confirm");
      setErrorCount((count) => count + 1);
      confirmRef.current?.focus();
      return;
    }
    if (!supabase) return;
    setBusy(true);
    setError(null);
    setErrorField(null);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      onDone();
    } catch (err) {
      setError(authErrorMessage(err));
      setErrorCount((count) => count + 1);
      // The keyed error line remounts with the new count; focus it once
      // the fresh node is in place.
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="main" className="relative flex min-h-dvh items-center justify-center bg-background px-4 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="absolute right-2 top-[max(0.5rem,env(safe-area-inset-top))]"><ThemeToggle /></div>
      <Card className="w-full max-w-sm rounded-[var(--radius)] border-[var(--hairline)] py-6 shadow-none">
        <CardHeader>
          <CardTitle className="text-[length:var(--type-display)] font-semibold tracking-[-0.02em]">
            <h1>Choose a new password</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-4" onSubmit={onSubmit}>
            <div className="flex flex-col gap-2">
              <Label htmlFor="new-password">New password</Label>
              <PasswordInput
                ref={passwordRef}
                id="new-password"
                name="new-password"
                autoComplete="new-password"
                aria-invalid={errorField === "password" ? true : undefined}
                aria-describedby={errorField === "password" ? "new-password-hint update-password-error" : "new-password-hint"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <p id="new-password-hint" className="text-sm text-muted-foreground">{PASSWORD_RULE}</p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="confirm-password">Confirm password</Label>
              <PasswordInput
                ref={confirmRef}
                id="confirm-password"
                name="confirm-password"
                autoComplete="new-password"
                aria-invalid={errorField === "confirm" ? true : undefined}
                aria-describedby={errorField === "confirm" ? "update-password-error" : undefined}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
            {error ? <p key={errorCount} id="update-password-error" ref={errorRef} tabIndex={-1} role="alert" className="error-shake text-sm text-[var(--danger-text)]">{error}</p> : null}
            <Button type="submit" disabled={busy} aria-busy={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              Save password
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function AuthScreen({ initialNotice, initialError }: { initialNotice?: string | null; initialError?: string | null }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(initialError ?? null);
  // Bumped on every failed submit; the error lines are keyed by it, so a
  // repeated failure remounts them and the shake animation replays.
  const [errorCount, setErrorCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);
  const [busy, setBusy] = useState(false);
  // "Resend confirmation email" shows once there is a reason to want one: a
  // sign-in refused for an unconfirmed address, a fresh sign-up, or a
  // confirmation link that came back expired.
  const [canResend, setCanResend] = useState(Boolean(initialError));
  const [resending, setResending] = useState(false);
  const [resendWait, setResendWait] = useState(0);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    document.title = mode === "signin" ? "Sign In · Fantasy Rankings" : "Sign Up · Fantasy Rankings";
  }, [mode]);

  useEffect(() => {
    const desktop = window.matchMedia("(pointer: fine) and (min-width: 760px)").matches;
    if (desktop) emailRef.current?.focus();
  }, []);

  // Count the resend cooldown down one second at a time.
  const resendWaiting = resendWait > 0;
  useEffect(() => {
    if (!resendWaiting) return;
    const timer = window.setInterval(() => setResendWait((seconds) => Math.max(0, seconds - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [resendWaiting]);

  async function onResendConfirmation() {
    const nextEmail = email.trim();
    if (!nextEmail) {
      setEmailError("Enter your email address, then resend.");
      setErrorCount((count) => count + 1);
      emailRef.current?.focus();
      return;
    }
    if (!supabase) return;
    setEmailError(null);
    setResending(true);
    setError(null);
    setNotice(null);
    try {
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: nextEmail,
        options: { emailRedirectTo: window.location.origin },
      });
      if (resendError) throw resendError;
      // Worded to hold whether or not the address has an account waiting.
      setNotice(`If ${nextEmail} still needs confirming, a new email is on its way. Check your inbox and spam folder.`);
      setResendWait(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setError(authErrorMessage(err, "The confirmation email could not be sent. Try again in a minute."));
      setErrorCount((count) => count + 1);
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setResending(false);
    }
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const nextEmail = email.trim();
    const nextEmailError = nextEmail ? null : "Enter your email address.";
    const nextPasswordError = !password
      ? "Enter your password."
      : mode === "signup" && password.length < PASSWORD_MIN_LENGTH
        ? PASSWORD_RULE
        : null;
    setEmailError(nextEmailError);
    setPasswordError(nextPasswordError);
    setError(null);
    if (nextEmailError || nextPasswordError) setErrorCount((count) => count + 1);
    if (nextEmailError) {
      emailRef.current?.focus();
      return;
    }
    if (nextPasswordError) {
      passwordRef.current?.focus();
      return;
    }
    if (!supabase) return;
    setBusy(true);
    setNotice(null);
    try {
      if (mode === "signup") {
        const { error: signUpError } = await supabase.auth.signUp({
          email: nextEmail,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (signUpError) throw signUpError;
        setNotice("Check your email to confirm your account, then sign in.");
        setMode("signin");
        setCanResend(true);
        setResendWait(RESEND_COOLDOWN_SECONDS);
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email: nextEmail, password });
        if (signInError) throw signInError;
      }
    } catch (err) {
      if (isEmailNotConfirmedError(err)) setCanResend(true);
      setError(authErrorMessage(err));
      setErrorCount((count) => count + 1);
      // The keyed error line remounts with the new count; focus it once
      // the fresh node is in place.
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  async function onResetPassword() {
    const nextEmail = email.trim();
    if (!nextEmail) {
      setEmailError("Enter your email address.");
      setErrorCount((count) => count + 1);
      emailRef.current?.focus();
      return;
    }
    if (!supabase) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(nextEmail, {
        redirectTo: window.location.origin,
      });
      if (resetError) throw resetError;
      setNotice("Check your email for a password reset link.");
    } catch (err) {
      setError(authErrorMessage(err));
      setErrorCount((count) => count + 1);
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="main" className="relative flex min-h-dvh items-center justify-center bg-background px-4 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="absolute right-2 top-[max(0.5rem,env(safe-area-inset-top))]"><ThemeToggle /></div>
      <SkipLink href="#auth-form">Skip to form</SkipLink>
      <Card className="w-full max-w-sm rounded-[var(--radius)] border-[var(--hairline)] py-6 shadow-none">
        <CardHeader>
          <CardTitle className="text-[length:var(--type-display)] font-semibold tracking-[-0.02em]">
            <h1 translate="no">Fantasy Rankings</h1>
          </CardTitle>
          <CardDescription>
            Rankings, lineup help and trade tools for your <span translate="no">Sleeper</span> leagues.{" "}
            {mode === "signin" ? "Sign in to see your leagues." : "Create an account to get started."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="auth-form" className="flex flex-col gap-4" onSubmit={onSubmit}>
            <div className="flex flex-col gap-2">
              <Label htmlFor="auth-email">Email</Label>
              <Input
                ref={emailRef}
                id="auth-email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                spellCheck={false}
                placeholder="name@example.com…"
                aria-invalid={emailError ? true : undefined}
                aria-describedby={emailError ? "auth-email-error" : undefined}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {emailError ? <p key={errorCount} id="auth-email-error" role="alert" className="error-shake text-sm text-[var(--danger-text)]">{emailError}</p> : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="auth-password">Password</Label>
              <PasswordInput
                ref={passwordRef}
                id="auth-password"
                name="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                placeholder="Your password…"
                aria-invalid={passwordError ? true : undefined}
                aria-describedby={
                  [mode === "signup" ? "auth-password-hint" : null, passwordError ? "auth-password-error" : null]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {mode === "signup" ? <p id="auth-password-hint" className="text-sm text-muted-foreground">{PASSWORD_RULE}</p> : null}
              {passwordError ? <p key={errorCount} id="auth-password-error" role="alert" className="error-shake text-sm text-[var(--danger-text)]">{passwordError}</p> : null}
            </div>
            {error ? <p key={errorCount} ref={errorRef} tabIndex={-1} role="alert" className="error-shake text-sm text-[var(--danger-text)]">{error}</p> : null}
            {/* Always mounted so a notice that arrives later is announced; out of the layout while empty. */}
            <div role="status" className={notice ? "text-sm text-[var(--stat-strength-readable)]" : "sr-only"}>{notice}</div>
            <Button type="submit" disabled={busy} aria-busy={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {mode === "signin" ? "Sign In" : "Sign Up"}
              {busy ? <span className="sr-only">{mode === "signin" ? "Signing in…" : "Creating account…"}</span> : null}
            </Button>
            {mode === "signin" ? (
              <Button type="button" variant="link" onClick={() => void onResetPassword()} disabled={busy}>
                Forgot password?
              </Button>
            ) : null}
            {mode === "signin" && canResend ? (
              <Button
                type="button"
                variant="link"
                onClick={() => void onResendConfirmation()}
                disabled={busy || resending || resendWaiting}
                aria-busy={resending}
              >
                {resending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                Resend confirmation email{resendWaiting ? ` (${resendWait}s)` : ""}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="link"
              onClick={() => {
                setMode(mode === "signin" ? "signup" : "signin");
                setError(null);
                setEmailError(null);
                setPasswordError(null);
                setNotice(null);
              }}
            >
              {mode === "signin" ? "New here? Create an account" : "Already have an account? Sign in"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function ConnectSleeper({
  email,
  loading,
  onConnected,
  onSignOut,
}: {
  email: string;
  loading: boolean;
  onConnected: () => Promise<void>;
  onSignOut: () => void;
}) {
  const [username, setUsername] = useState("");
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCount, setErrorCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    document.title = "Connect Sleeper · Fantasy Rankings";
    const desktop = window.matchMedia("(pointer: fine) and (min-width: 760px)").matches;
    if (desktop) usernameRef.current?.focus();
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    // People copy the name as Sleeper shows it, with the @ in front.
    const nextUsername = username.trim().replace(/^@+/, "");
    if (!nextUsername) {
      setUsernameError("Enter your Sleeper username.");
      setError(null);
      usernameRef.current?.focus();
      return;
    }
    setUsernameError(null);
    setBusy(true);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) throw new Error("You are signed out. Sign in again, then connect Sleeper.");
      let res: Response;
      try {
        res = await fetch("/api/user", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ username: nextUsername }),
        });
      } catch {
        throw new Error("Fantasy Rankings couldn’t be reached. Check your connection, then try again.");
      }
      if (!res.ok) throw new Error(sleeperConnectErrorMessage(res.status, nextUsername));
      const data = (await res.json().catch(() => ({}))) as { sleeperUsername?: unknown };
      // The app replaces this screen as soon as the link is read back, so the
      // confirmation of which account matched rides along as a toast.
      const linkedAs = typeof data.sleeperUsername === "string" && data.sleeperUsername ? data.sleeperUsername : nextUsername;
      toast.success(`Linked as @${linkedAs}`);
      await onConnected();
    } catch (err) {
      setError(authErrorMessage(err));
      setErrorCount((count) => count + 1);
      // The keyed error line remounts with the new count; focus it once
      // the fresh node is in place.
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="main" className="relative flex min-h-dvh items-center justify-center bg-background px-4 py-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="absolute right-2 top-[max(0.5rem,env(safe-area-inset-top))]"><ThemeToggle /></div>
      <SkipLink href="#connect-form">Skip to form</SkipLink>
      <Card className="w-full max-w-sm rounded-[var(--radius)] border-[var(--hairline)] py-6 shadow-none">
        <CardHeader>
          <CardTitle className="text-[length:var(--type-display)] font-semibold tracking-[-0.02em]">
            <h1>Connect <span translate="no">Sleeper</span></h1>
          </CardTitle>
          <CardDescription>
            Signed in as {email}. Enter your <span translate="no">Sleeper</span> username and we will pull in your leagues — no
            <span translate="no"> Sleeper</span> password needed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form id="connect-form" className="flex flex-col gap-4" onSubmit={onSubmit}>
            <div className="flex flex-col gap-2">
              <Label htmlFor="sleeper-username"><span translate="no">Sleeper</span> username</Label>
              <Input
                ref={usernameRef}
                id="sleeper-username"
                name="sleeper-handle"
                type="text"
                // Not the sign-in name: keep browsers and password managers
                // from offering the account email here.
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                inputMode="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="sleepername…"
                aria-invalid={usernameError ? true : undefined}
                aria-describedby={usernameError ? "sleeper-username-hint sleeper-username-error" : "sleeper-username-hint"}
              />
              <p id="sleeper-username-hint" className="text-sm text-muted-foreground">
                In the <span translate="no">Sleeper</span> app, open your profile: your username is the @name. Only <span translate="no">Sleeper</span> leagues are supported.
              </p>
              {usernameError ? <p id="sleeper-username-error" role="alert" className="text-sm text-[var(--danger-text)]">{usernameError}</p> : null}
            </div>
            {error ? <p key={errorCount} ref={errorRef} tabIndex={-1} role="alert" className="text-sm text-[var(--danger-text)]">{error}</p> : null}
            <Button type="submit" disabled={busy || loading} aria-busy={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              Connect
              {busy ? <span className="sr-only">Connecting…</span> : null}
            </Button>
            <Button type="button" variant="link" onClick={onSignOut}>
              Sign out
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
