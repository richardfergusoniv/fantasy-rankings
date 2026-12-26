import { describe, expect, it } from "vitest";
import { authUrlErrorMessage, parseAuthUrlError, stripAuthUrlError } from "./auth-url-error";

const EXPIRED_HASH =
  "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&sb=";

describe("parseAuthUrlError", () => {
  it("reads an expired link from the hash", () => {
    expect(parseAuthUrlError(EXPIRED_HASH, "")).toEqual({
      error: "access_denied",
      code: "otp_expired",
      description: "Email link is invalid or has expired",
    });
  });

  it("reads the PKCE form from the query string", () => {
    expect(parseAuthUrlError("", "?error=access_denied&error_code=otp_expired")?.code).toBe("otp_expired");
  });

  it("returns null for ordinary URLs", () => {
    expect(parseAuthUrlError("", "")).toBeNull();
    expect(parseAuthUrlError("#main-content", "?c1=123&c2=456")).toBeNull();
    expect(parseAuthUrlError("#access_token=abc&type=recovery", "")).toBeNull();
  });

  it("ignores a description with no error beside it", () => {
    expect(parseAuthUrlError("#error_description=hello", "")).toBeNull();
  });
});

describe("stripAuthUrlError", () => {
  it("removes the error hash and keeps the path", () => {
    expect(stripAuthUrlError("/", "", EXPIRED_HASH)).toBe("/");
  });

  it("keeps unrelated query parameters", () => {
    expect(stripAuthUrlError("/", "?c1=123&error=access_denied&error_code=otp_expired&c2=456", "")).toBe(
      "/?c1=123&c2=456",
    );
  });

  it("leaves URLs without an auth error alone", () => {
    expect(stripAuthUrlError("/players", "?c1=123", "#main-content")).toBe("/players?c1=123#main-content");
    expect(stripAuthUrlError("/", "", "#access_token=abc&type=recovery")).toBe("/#access_token=abc&type=recovery");
  });
});

describe("authUrlErrorMessage", () => {
  it("explains an expired or used link and points at the next step", () => {
    const message = authUrlErrorMessage({ error: "access_denied", code: "otp_expired", description: null });
    expect(message).toMatch(/expired or was already used/);
    expect(message).toMatch(/Request a new one below/);
  });

  it("recognises expiry from the description when the code is missing", () => {
    expect(
      authUrlErrorMessage({ error: "access_denied", code: null, description: "Email link is invalid or has expired" }),
    ).toMatch(/expired/);
  });

  it("never echoes the provider's text for an unknown error", () => {
    const message = authUrlErrorMessage({ error: "server_error", code: "unexpected_failure", description: "<b>boom</b>" });
    expect(message).toBe("That link didn’t work. Request a new one below.");
  });
});
