import { describe, expect, it } from "vitest";
import { authErrorMessage, isEmailNotConfirmedError, sleeperConnectErrorMessage } from "./auth-error-message";

describe("authErrorMessage", () => {
  it("maps email send rate limit by message (screenshot case)", () => {
    expect(authErrorMessage(new Error("email rate limit exceeded"))).toMatch(/about an hour/i);
  });

  it("maps email send rate limit by code", () => {
    expect(
      authErrorMessage({ message: "email rate limit exceeded", code: "over_email_send_rate_limit", status: 429 }),
    ).toMatch(/confirmation emails/i);
  });

  it("maps request rate limits separately", () => {
    expect(
      authErrorMessage({ message: "Request rate limit reached", code: "over_request_rate_limit", status: 429 }),
    ).toMatch(/wait a minute/i);
  });

  it("maps unauthorized recipient addresses", () => {
    expect(
      authErrorMessage({
        message: "email address not authorized",
        code: "email_address_not_authorized",
      }),
    ).toMatch(/cannot send email/i);
  });

  it("maps already-registered users to copy that neither confirms the account nor dead-ends", () => {
    const copy = "If you already have an account, sign in or reset your password.";
    expect(authErrorMessage(new Error("User already registered"))).toBe(copy);
    expect(
      authErrorMessage({ message: "User already registered", code: "user_already_exists", status: 422 }),
    ).toBe(copy);
  });

  it("maps invalid credentials", () => {
    expect(
      authErrorMessage({ message: "Invalid login credentials", code: "invalid_credentials" }),
    ).toBe("Incorrect email or password.");
  });

  it("falls back for unknown snake_case provider codes", () => {
    expect(authErrorMessage(new Error("some_obscure_auth_failure"))).toBe("Something went wrong. Try again.");
  });

  it("keeps ordinary Error messages that are already readable", () => {
    expect(authErrorMessage(new Error("You are signed out. Sign in again."))).toBe(
      "You are signed out. Sign in again.",
    );
  });
});

describe("isEmailNotConfirmedError", () => {
  it("recognises the code and the message", () => {
    expect(isEmailNotConfirmedError({ message: "Email not confirmed", code: "email_not_confirmed" })).toBe(true);
    expect(isEmailNotConfirmedError(new Error("Email not confirmed"))).toBe(true);
  });

  it("is false for other failures", () => {
    expect(isEmailNotConfirmedError({ message: "Invalid login credentials", code: "invalid_credentials" })).toBe(false);
    expect(isEmailNotConfirmedError(null)).toBe(false);
  });

  it("pairs with copy that points at the resend action", () => {
    expect(authErrorMessage({ message: "Email not confirmed", code: "email_not_confirmed" })).toMatch(/resend it below/);
  });
});

describe("sleeperConnectErrorMessage", () => {
  it("names the username that was not found and says where to look", () => {
    const message = sleeperConnectErrorMessage(404, "notarealuser");
    expect(message).toContain("notarealuser");
    expect(message).toMatch(/@name on your Sleeper profile/);
  });

  it("blames Sleeper, not the user, when the lookup fails upstream", () => {
    expect(sleeperConnectErrorMessage(502, "someone")).toMatch(/Sleeper isn’t answering/);
  });

  it("asks for a new sign-in when the session is gone", () => {
    expect(sleeperConnectErrorMessage(401, "someone")).toMatch(/Sign in again/);
  });

  it("never passes the server's raw text through", () => {
    for (const status of [400, 413, 429, 500, 502, 418]) {
      const message = sleeperConnectErrorMessage(status, "someone");
      expect(message).not.toMatch(/internal error|failed to look up/i);
      expect(message).toMatch(/\.$/);
    }
  });
});
