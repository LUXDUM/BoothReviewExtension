import { describe, expect, it } from "vitest";
import {
  isValidReviewBody,
  normalizeApiUser,
  normalizeReactions,
  resolveImageUrl,
  validateDisplayNameInput,
} from "../src/core/review.js";

describe("validateDisplayNameInput", () => {
  it("treats empty / whitespace-only as null (back to the Discord name)", () => {
    expect(validateDisplayNameInput("")).toEqual({ ok: true, value: null });
    expect(validateDisplayNameInput("   ")).toEqual({ ok: true, value: null });
  });

  it("trims and accepts 1..32 characters", () => {
    expect(validateDisplayNameInput("  たかだん  ")).toEqual({
      ok: true,
      value: "たかだん",
    });
    expect(validateDisplayNameInput("あ".repeat(32))).toEqual({
      ok: true,
      value: "あ".repeat(32),
    });
    // 絵文字はコードポイント単位で数える
    expect(validateDisplayNameInput("🎉".repeat(32)).ok).toBe(true);
  });

  it("rejects more than 32 characters", () => {
    const result = validateDisplayNameInput("あ".repeat(33));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("32文字以内");
  });
});

describe("normalizeReactions", () => {
  it("orders by the allowed set and drops zero counts / unknown emoji", () => {
    expect(
      normalizeReactions([
        { emoji: "🎉", count: 2, reacted: false },
        { emoji: "👍", count: 3, reacted: true },
        { emoji: "❤️", count: 0, reacted: false },
        { emoji: "🔥", count: 9, reacted: true },
      ]),
    ).toEqual([
      { emoji: "👍", count: 3, reacted: true },
      { emoji: "🎉", count: 2, reacted: false },
    ]);
  });

  it("returns an empty list for missing data", () => {
    expect(normalizeReactions(undefined)).toEqual([]);
    expect(normalizeReactions(null)).toEqual([]);
    expect(normalizeReactions([])).toEqual([]);
  });
});

describe("isValidReviewBody", () => {
  it("accepts from a single character", () => {
    expect(isValidReviewBody("良")).toBe(true);
    expect(isValidReviewBody("あ".repeat(2000))).toBe(true);
  });

  it("rejects empty, whitespace-only, and overlong bodies", () => {
    expect(isValidReviewBody("")).toBe(false);
    expect(isValidReviewBody("   ")).toBe(false);
    expect(isValidReviewBody("あ".repeat(2001))).toBe(false);
  });
});

describe("normalizeApiUser", () => {
  it("accepts the current contract shape", () => {
    expect(
      normalizeApiUser({
        id: 1,
        displayName: "表示名",
        avatarUrl: "https://example.com/a.png",
        customDisplayName: "表示名",
      }),
    ).toEqual({
      id: 1,
      displayName: "表示名",
      avatarUrl: "https://example.com/a.png",
      customDisplayName: "表示名",
    });
  });

  it("defaults a missing customDisplayName to null and strips extra fields", () => {
    expect(
      normalizeApiUser({ id: "2", displayName: "名前", avatarUrl: null, extra: 1 }),
    ).toEqual({ id: "2", displayName: "名前", avatarUrl: null, customDisplayName: null });
  });

  it("rejects malformed users", () => {
    expect(normalizeApiUser(null)).toBeNull();
    expect(normalizeApiUser({ id: 1, avatarUrl: null })).toBeNull();
    expect(
      normalizeApiUser({ id: 1, displayName: "名前", avatarUrl: 3 }),
    ).toBeNull();
    expect(
      normalizeApiUser({ id: 1, displayName: "名前", avatarUrl: null, customDisplayName: 3 }),
    ).toBeNull();
  });
});

describe("resolveImageUrl", () => {
  it("prefixes the API origin to relative paths", () => {
    expect(resolveImageUrl("/v1/images/42", "https://reviews.example.com")).toBe(
      "https://reviews.example.com/v1/images/42",
    );
    expect(resolveImageUrl("v1/images/42", "https://reviews.example.com/")).toBe(
      "https://reviews.example.com/v1/images/42",
    );
  });

  it("keeps absolute URLs and returns null for missing values", () => {
    expect(resolveImageUrl("https://cdn.example.com/x.png")).toBe(
      "https://cdn.example.com/x.png",
    );
    expect(resolveImageUrl(null)).toBeNull();
    expect(resolveImageUrl(undefined)).toBeNull();
    expect(resolveImageUrl("")).toBeNull();
  });
});
