import { API_ORIGIN } from "../shared/config";
import type {
  ApiReaction,
  ApiReview,
  ApiReviewImage,
  ApiReviewsResponse,
  ApiUser,
} from "../shared/types";

/**
 * レビュー機能まわりの純粋ロジック (表示名検証・リアクション・画像URL等)。
 * DOM に依存しないのでそのままテストできる。
 */

/** リアクションで使える絵文字 (サーバーの許可セット・表示順) */
export const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🎉"] as const;

export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export function isReactionEmoji(value: string): value is ReactionEmoji {
  return (REACTION_EMOJIS as readonly string[]).includes(value);
}

/**
 * サーバーから返ったリアクション集計を表示用に整える。
 * 許可セット順に並べ、count が 0 以下・未知の絵文字は落とす。
 */
export function normalizeReactions(
  reactions: readonly ApiReaction[] | null | undefined,
): ApiReaction[] {
  if (!reactions) return [];
  const byEmoji = new Map<string, ApiReaction>();
  for (const r of reactions) {
    if (!r || typeof r.emoji !== "string" || typeof r.count !== "number") continue;
    if (r.count <= 0 || !isReactionEmoji(r.emoji)) continue;
    byEmoji.set(r.emoji, { emoji: r.emoji, count: r.count, reacted: r.reacted === true });
  }
  return REACTION_EMOJIS.flatMap((emoji) => {
    const found = byEmoji.get(emoji);
    return found ? [found] : [];
  });
}

/** レビュー本文が投稿可能か (1文字以上、上限2000文字) */
export const REVIEW_BODY_MAX_LENGTH = 2000;

export function isValidReviewBody(body: string): boolean {
  const trimmed = body.trim();
  return trimmed.length >= 1 && body.length <= REVIEW_BODY_MAX_LENGTH;
}

// ---- 表示名 ----

export const DISPLAY_NAME_MAX_LENGTH = 32;

export type DisplayNameValidation =
  | { ok: true; /** PATCH /v1/me へ送る値。null は Discord の名前に戻す */ value: string | null }
  | { ok: false; message: string };

/**
 * 表示名入力を検証する。
 * 空 (空白のみ含む) は null = Discord の名前に戻す。それ以外は trim 後 1〜32文字。
 */
export function validateDisplayNameInput(input: string): DisplayNameValidation {
  const trimmed = input.trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if ([...trimmed].length > DISPLAY_NAME_MAX_LENGTH) {
    return {
      ok: false,
      message: `表示名は${DISPLAY_NAME_MAX_LENGTH}文字以内で入力してください`,
    };
  }
  return { ok: true, value: trimmed };
}

/**
 * API から来た user を新契約の形に正規化する。不正なら null。
 * 旧セッションに残った余分なフィールドはここで落とす
 * (customDisplayName が無い旧データは未設定として扱い、再ログインを強いない)。
 */
export function normalizeApiUser(value: unknown): ApiUser | null {
  if (typeof value !== "object" || value === null) return null;
  const user = value as Record<string, unknown>;
  if (typeof user.id !== "number" && typeof user.id !== "string") return null;
  if (typeof user.displayName !== "string" || user.displayName.length === 0) return null;
  if (typeof user.avatarUrl !== "string" && user.avatarUrl !== null) return null;
  if (
    user.customDisplayName !== undefined &&
    typeof user.customDisplayName !== "string" &&
    user.customDisplayName !== null
  ) {
    return null;
  }
  return {
    id: user.id,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl as string | null,
    customDisplayName: (user.customDisplayName as string | null | undefined) ?? null,
  };
}

// ---- 添付画像 (最大3枚) ----

/** 1レビューに付けられる画像の上限 */
export const MAX_REVIEW_IMAGES = 3;

/**
 * 画像を追加できるか判定する。超える場合は表示用メッセージ、収まる場合は null。
 * currentCount は既存の保持分 + 選択済みの新規分。
 */
export function imageLimitError(currentCount: number, addingCount: number): string | null {
  return currentCount + addingCount > MAX_REVIEW_IMAGES
    ? `画像は${MAX_REVIEW_IMAGES}枚までです`
    : null;
}

/**
 * 表示用の添付画像一覧。images を優先し、無ければ imageUrls から作る
 * (その場合 id は不明なので null)。
 */
export function getReviewImages(
  review: Pick<ApiReview, "images" | "imageUrls">,
): { id: number | null; url: string }[] {
  if (Array.isArray(review.images) && review.images.length > 0) {
    return review.images
      .filter((image) => image && typeof image.url === "string" && image.url.length > 0)
      .map((image) => ({ id: image.id, url: image.url }));
  }
  if (Array.isArray(review.imageUrls)) {
    return review.imageUrls
      .filter((url) => typeof url === "string" && url.length > 0)
      .map((url) => ({ id: null, url }));
  }
  return [];
}

/**
 * 編集PATCHの keepImageIds を組み立てる。
 * 残す既存画像の id を元の順序でカンマ区切りにする。全部消す場合は空文字
 * (サーバー契約: 空文字=全削除、フィールド無し=全保持)。
 */
export function buildKeepImageIds(
  existingImages: readonly ApiReviewImage[],
  removedImageIds: ReadonlySet<number> | readonly number[],
): string {
  const removed =
    removedImageIds instanceof Set ? removedImageIds : new Set(removedImageIds);
  return existingImages
    .filter((image) => !removed.has(image.id))
    .map((image) => String(image.id))
    .join(",");
}

// ---- 自分のレビュー / インライン編集 ----

/**
 * 一覧レスポンスから自分のレビューを分ける。
 * サーバー側で reviews から除外される契約だが、重複して来ても
 * 先頭固定と二重表示にならないようここでも落とす。
 */
export function splitMyReview(response: Pick<ApiReviewsResponse, "reviews" | "myReview">): {
  mine: ApiReview | null;
  reviews: ApiReview[];
} {
  const mine = response.myReview ?? null;
  const reviews = mine
    ? response.reviews.filter((review) => review.id !== mine.id)
    : [...response.reviews];
  return { mine, reviews };
}

/** 投稿フォームを出すか。ログイン中かつ未投稿の商品ページだけ */
export function shouldShowPostForm(opts: {
  loggedIn: boolean;
  mine: ApiReview | null;
  isShop: boolean;
}): boolean {
  return opts.loggedIn && !opts.isShop && opts.mine === null;
}

/** インライン編集の下書き。元のレビューは書き換えないのでキャンセルでそのまま戻せる */
export type InlineEditDraft = {
  rating: number;
  body: string;
  /** 削除予定の既存画像 id */
  removedImageIds: Set<number>;
};

export function startInlineEdit(review: ApiReview): InlineEditDraft {
  return { rating: review.rating, body: review.body, removedImageIds: new Set() };
}

/** 既存画像の削除予定を切り替えた新しい下書きを返す */
export function toggleRemovedImage(
  draft: InlineEditDraft,
  imageId: number,
): InlineEditDraft {
  const removedImageIds = new Set(draft.removedImageIds);
  if (removedImageIds.has(imageId)) {
    removedImageIds.delete(imageId);
  } else {
    removedImageIds.add(imageId);
  }
  return { ...draft, removedImageIds };
}

/** 編集保存時に残る画像の枚数 (既存の保持分 + 新規分) */
export function editImageCount(
  review: ApiReview,
  draft: InlineEditDraft,
  newImageCount: number,
): number {
  const kept = getReviewImages(review).filter(
    (image) => image.id === null || !draft.removedImageIds.has(image.id),
  ).length;
  return kept + newImageCount;
}

// ---- 画像URL ----

/**
 * レビュー画像の相対パス ("/v1/images/<imageId>") を絶対URLにする。
 * 既に絶対URLならそのまま、null / 空なら null。
 */
export function resolveImageUrl(
  imageUrl: string | null | undefined,
  apiOrigin: string = API_ORIGIN,
): string | null {
  if (!imageUrl) return null;
  if (/^https?:\/\//i.test(imageUrl)) return imageUrl;
  return `${apiOrigin.replace(/\/$/, "")}/${imageUrl.replace(/^\//, "")}`;
}
