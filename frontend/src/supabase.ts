import { createClient, type Session } from "@supabase/supabase-js";
import { parseAuthUrlError, stripAuthUrlError, type AuthUrlError } from "./lib/auth-url-error";

/**
 * Browser Supabase client for Fantasy Rankings (Phase 2 auth).
 *
 * Uses the public anon key — safe to expose; Row Level Security in the
 * database is what actually protects per-user data. The URL and anon key
 * come from Vite env vars (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).
 * Those should match SUPABASE_URL / SUPABASE_ANON_KEY. The Vite config
 * copies the server or NEXT_PUBLIC_ names into the VITE_ names when the
 * VITE_ pair is unset.
 */

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

/**
 * A failed email link (expired, already used) arrives with its error in the
 * URL. Read it once, before the client starts, and clean the address: the
 * client reports the error to nobody and leaves it in the address bar, where
 * it would survive a reload and travel with a copied link.
 */
function takeAuthUrlError(): AuthUrlError | null {
  if (typeof window === "undefined") return null;
  const { pathname, search, hash } = window.location;
  const urlError = parseAuthUrlError(hash, search);
  if (urlError) window.history.replaceState(window.history.state, "", stripAuthUrlError(pathname, search, hash));
  return urlError;
}

/** The auth error this page load arrived with, if any. */
export const initialAuthUrlError = isSupabaseConfigured ? takeAuthUrlError() : null;

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!)
  : null;

export type { Session };

/** Current session's access token, or null when signed out. */
export async function getAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Current session user id, or null when signed out. */
export async function getSessionUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}
