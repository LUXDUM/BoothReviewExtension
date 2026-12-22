import { describe, expect, it } from "vitest";
import {
  MAX_REVIEW_IMAGES,
  buildKeepImageIds,
  editImageCount,
  getReviewImages,
  imageLimitError,
  isValidReviewBody,
  normalizeApiUser,
  normalizeReactions,
  resolveImageUrl,
  shouldShowPostForm,
  splitMyReview,
  startInlineEdit,
  toggleRemovedImage,
  validateDisplayNameInput,
} from "../src/core/review.js";
import type { ApiReview } from "../src/shared/types.js";

function makeReview(partial: Partial<ApiReview> = {}): ApiReview {
  return {
    id: 1,
    rating: 5,
    body: "良い",
    images: [
      { id: 10, url: "/v1/images/10" },
      { id: 11, url: "/v1/images/11" },
      { id: 12, url: "/v1/images/12" },
    ],
    imageUrls: ["/v1/images/10", "/v1/images/11", "/v1/images/12"],
    reactions: [],
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...partial,
  };
}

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

describe("image limit (3枚まで)", () => {
  it("allows up to 3 images in total", () => {
    expect(MAX_REVIEW_IMAGES).toBe(3);
    expect(imageLimitError(0, 3)).toBeNull();
    expect(imageLimitError(2, 1)).toBeNull();
    expect(imageLimitError(3, 0)).toBeNull();
  });

  it("rejects selections that exceed 3 in total", () => {
    expect(imageLimitError(0, 4)).toBe("画像は3枚までです");
    expect(imageLimitError(2, 2)).toBe("画像は3枚までです");
    expect(imageLimitError(3, 1)).toBe("画像は3枚までです");
  });
});

describe("getReviewImages", () => {
  it("prefers images with ids", () => {
    expect(getReviewImages(makeReview())).toEqual([
      { id: 10, url: "/v1/images/10" },
      { id: 11, url: "/v1/images/11" },
      { id: 12, url: "/v1/images/12" },
    ]);
  });

  it("falls back to imageUrls when images is empty", () => {
    expect(
      getReviewImages(makeReview({ images: [], imageUrls: ["/v1/images/7"] })),
    ).toEqual([{ id: null, url: "/v1/images/7" }]);
    expect(getReviewImages(makeReview({ images: [], imageUrls: [] }))).toEqual([]);
  });
});

describe("buildKeepImageIds", () => {
  const existing = makeReview().images;

  it("keeps all ids in order when nothing is removed", () => {
    expect(buildKeepImageIds(existing, new Set())).toBe("10,11,12");
  });

  it("drops removed ids and keeps the original order", () => {
    expect(buildKeepImageIds(existing, new Set([11]))).toBe("10,12");
    expect(buildKeepImageIds(existing, [12, 10])).toBe("11");
  });

  it("returns an empty string when all are removed (全削除)", () => {
    expect(buildKeepImageIds(existing, new Set([10, 11, 12]))).toBe("");
    expect(buildKeepImageIds([], new Set())).toBe("");
  });
});

describe("splitMyReview / shouldShowPostForm", () => {
  it("separates myReview from the list", () => {
    const mine = makeReview({ id: 1 });
    const other = makeReview({ id: 2 });
    expect(splitMyReview({ reviews: [other], myReview: mine })).toEqual({
      mine,
      reviews: [other],
    });
  });

  it("drops a duplicated myReview from reviews defensively", () => {
    const mine = makeReview({ id: 1 });
    const other = makeReview({ id: 2 });
    expect(splitMyReview({ reviews: [mine, other], myReview: mine }).reviews).toEqual([
      other,
    ]);
  });

  it("handles missing / null myReview (未ログイン・未投稿)", () => {
    const other = makeReview({ id: 2 });
    expect(splitMyReview({ reviews: [other], myReview: null })).toEqual({
      mine: null,
      reviews: [other],
    });
    expect(splitMyReview({ reviews: [other] }).mine).toBeNull();
  });

  it("shows the post form only when logged in, not posted, and on an item page", () => {
    const mine = makeReview();
    expect(shouldShowPostForm({ loggedIn: true, mine: null, isShop: false })).toBe(true);
    expect(shouldShowPostForm({ loggedIn: true, mine, isShop: false })).toBe(false);
    expect(shouldShowPostForm({ loggedIn: false, mine: null, isShop: false })).toBe(false);
    expect(shouldShowPostForm({ loggedIn: true, mine: null, isShop: true })).toBe(false);
  });
});

describe("inline edit draft", () => {
  it("starts from the review without mutating it (キャンセルで戻せる)", () => {
    const review = makeReview();
    const draft = startInlineEdit(review);
    expect(draft).toEqual({ rating: 5, body: "良い", removedImageIds: new Set() });
    const changed = toggleRemovedImage({ ...draft, rating: 3, body: "変更" }, 11);
    expect(changed.rating).toBe(3);
    expect(review.rating).toBe(5);
    expect(review.body).toBe("良い");
    expect(draft.removedImageIds.size).toBe(0);
  });

  it("toggles removed existing images on and off", () => {
    const review = makeReview();
    let draft = startInlineEdit(review);
    draft = toggleRemovedImage(draft, 10);
    draft = toggleRemovedImage(draft, 12);
    expect(buildKeepImageIds(review.images, draft.removedImageIds)).toBe("11");
    draft = toggleRemovedImage(draft, 10);
    expect(buildKeepImageIds(review.images, draft.removedImageIds)).toBe("10,11");
  });

  it("counts kept existing plus new images against the limit", () => {
    const review = makeReview();
    let draft = startInlineEdit(review);
    expect(editImageCount(review, draft, 0)).toBe(3);
    expect(imageLimitError(editImageCount(review, draft, 0), 1)).not.toBeNull();
    draft = toggleRemovedImage(draft, 11);
    expect(editImageCount(review, draft, 1)).toBe(3);
    expect(imageLimitError(editImageCount(review, draft, 1), 1)).not.toBeNull();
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
