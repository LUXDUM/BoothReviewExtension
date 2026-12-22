import { describe, expect, it } from "vitest";
import {
  buildLoginUrl,
  isSessionExpired,
  isValidSession,
  normalizeSession,
  parseAuthRedirect,
  type AuthSession,
} from "../src/core/auth.js";

const session: AuthSession = {
  token: "token-value",
  expiresAt: "2027-01-01T00:00:00.000Z",
  user: {
    id: 1,
    displayName: "たかだん",
    avatarUrl: null,
    customDisplayName: null,
  },
};

describe("buildLoginUrl", () => {
  it("builds the discord start URL with redirect_uri and state", () => {
    const url = new URL(
      buildLoginUrl(
        "https://reviews.luxdum.win",
        "https://abcdef.chromiumapp.org/discord",
        "state-123",
      ),
    );
    expect(url.origin).toBe("https://reviews.luxdum.win");
    expect(url.pathname).toBe("/auth/discord/start");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://abcdef.chromiumapp.org/discord",
    );
    expect(url.searchParams.get("state")).toBe("state-123");
  });
});

describe("parseAuthRedirect", () => {
  it("extracts the code when state matches", () => {
    expect(
      parseAuthRedirect("https://abcdef.chromiumapp.org/discord?code=abc&state=s1", "s1"),
    ).toEqual({ ok: true, code: "abc" });
  });

  it("rejects a state mismatch", () => {
    const result = parseAuthRedirect(
      "https://abcdef.chromiumapp.org/discord?code=abc&state=other",
      "s1",
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a missing state", () => {
    const result = parseAuthRedirect(
      "https://abcdef.chromiumapp.org/discord?code=abc",
      "s1",
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a missing code", () => {
    const result = parseAuthRedirect(
      "https://abcdef.chromiumapp.org/discord?state=s1",
      "s1",
    );
    expect(result.ok).toBe(false);
  });

  it("rejects an error response", () => {
    const result = parseAuthRedirect(
      "https://abcdef.chromiumapp.org/discord?error=access_denied&state=s1",
      "s1",
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a malformed URL", () => {
    expect(parseAuthRedirect("not a url", "s1").ok).toBe(false);
  });
});

describe("isValidSession / isSessionExpired", () => {
  it("accepts a well-formed session", () => {
    expect(isValidSession(session)).toBe(true);
  });

  it("rejects missing token, user fields, and bad expiry", () => {
    expect(isValidSession({ ...session, token: "" })).toBe(false);
    expect(
      isValidSession({ ...session, user: { ...session.user, displayName: 1 } }),
    ).toBe(false);
    expect(
      isValidSession({ ...session, user: { ...session.user, customDisplayName: 1 } }),
    ).toBe(false);
    expect(isValidSession({ ...session, expiresAt: "not-a-date" })).toBe(false);
    expect(isValidSession(null)).toBe(false);
    expect(isValidSession("session")).toBe(false);
  });

  it("treats expiresAt at or before now as expired", () => {
    const now = new Date("2026-12-22T00:00:00.000Z");
    expect(isSessionExpired(session, now)).toBe(false);
    expect(
      isSessionExpired({ ...session, expiresAt: "2026-12-22T00:00:00.000Z" }, now),
    ).toBe(true);
    expect(
      isSessionExpired({ ...session, expiresAt: "2026-12-21T23:59:59.000Z" }, now),
    ).toBe(true);
  });
});

describe("normalizeSession", () => {
  it("strips fields outside the current contract and defaults customDisplayName", () => {
    const legacy = {
      token: "token-value",
      expiresAt: "2027-01-01T00:00:00.000Z",
      user: { id: 1, displayName: "たかだん", avatarUrl: null, legacyField: "x" },
    };
    expect(normalizeSession(legacy)).toEqual({
      token: "token-value",
      expiresAt: "2027-01-01T00:00:00.000Z",
      user: { id: 1, displayName: "たかだん", avatarUrl: null, customDisplayName: null },
    });
  });

  it("keeps a custom display name", () => {
    const custom = {
      ...session,
      user: { ...session.user, displayName: "表示名", customDisplayName: "表示名" },
    };
    expect(normalizeSession(custom)?.user.customDisplayName).toBe("表示名");
  });
});
