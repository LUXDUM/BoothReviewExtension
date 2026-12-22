import { API_ORIGIN } from "../shared/config";
import type { ApiReaction, ApiUser } from "../shared/types";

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

// ---- 画像URL ----

/**
 * レビュー画像の相対パス ("/v1/images/<reviewId>") を絶対URLにする。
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
