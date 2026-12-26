/**
 * Supabase sends a failed email link (expired, already used, denied) back to
 * the app with `error`, `error_code` and `error_description` in the URL hash,
 * or in the query string for the PKCE flow. These helpers read them, turn them
 * into a notice for the sign-in screen, and remove them from the address.
 */

export type AuthUrlError = {
  error: string | null;
  code: string | null;
  description: string | null;
};

const ERROR_KEYS = ["error", "error_code", "error_description"] as const;
/** Keys Supabase adds beside an error in the hash; they mean nothing alone. */
const HASH_COMPANION_KEYS = ["sb"] as const;

function paramsOf(part: string): URLSearchParams {
  return new URLSearchParams(part.replace(/^[#?]/, ""));
}

function readError(params: URLSearchParams): AuthUrlError | null {
  const error = params.get("error");
  const code = params.get("error_code");
  if (!error && !code) return null;
  return { error: error || null, code: code || null, description: params.get("error_description") || null };
}

/** The auth error carried by a URL's hash or query string, or null when there is none. */
export function parseAuthUrlError(hash: string, search: string): AuthUrlError | null {
  return readError(paramsOf(hash)) ?? readError(paramsOf(search));
}

/**
 * The same path, query and hash without the auth error parameters. Other
 * query parameters (saved views, comparison picks) and a plain hash are kept.
 */
export function stripAuthUrlError(pathname: string, search: string, hash: string): string {
  const query = paramsOf(search);
  if (readError(query)) {
    for (const key of ERROR_KEYS) query.delete(key);
  }
  const queryText = query.toString();

  let hashText = hash;
  const fragment = paramsOf(hash);
  if (readError(fragment)) {
    for (const key of [...ERROR_KEYS, ...HASH_COMPANION_KEYS]) fragment.delete(key);
    const rest = fragment.toString();
    hashText = rest ? `#${rest}` : "";
  }
  return `${pathname}${queryText ? `?${queryText}` : ""}${hashText}`;
}

/** Sign-in screen copy for a failed email link. */
export function authUrlErrorMessage(urlError: AuthUrlError): string {
  const code = (urlError.code ?? "").toLowerCase();
  const description = (urlError.description ?? "").toLowerCase();
  if (code === "otp_expired" || description.includes("expired") || description.includes("invalid")) {
    return "That link has expired or was already used. Request a new one below.";
  }
  if (code === "over_email_send_rate_limit" || code === "over_request_rate_limit") {
    return "Too many attempts. Wait a minute, then request a new link below.";
  }
  return "That link didn’t work. Request a new one below.";
}
