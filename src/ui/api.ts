import { buildMultipartPayload } from "../shared/multipart";
import type {
  ApiErrorResponse,
  ApiMeResponse,
  ApiMineResponse,
  ApiRatingsResponse,
  ApiReactionsResponse,
  ApiRequestMessage,
  ApiResponseMessage,
  ApiReviewsResponse,
  ApiSummaryResponse,
  ApiUpdateMeResponse,
  ApiUser,
  AuthRequestMessage,
  AuthResponseMessage,
  ExtensionRequestMessage,
  MultipartPayload,
  ReviewSort,
} from "../shared/types";

/**
 * Content script 側のAPIクライアント。
 * fetch は Service Worker (background) にメッセージで依頼するだけ。
 * 認証トークンは background が保存済みセッションから自動で付けるため、
 * ここでは匿名IDもトークンも扱わない。
 */

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code?: string; message: string };

type ChromeRuntime = {
  sendMessage(
    message: ExtensionRequestMessage,
    callback: (response: unknown) => void,
  ): void;
  lastError?: { message?: string };
};

type ChromeLike = { runtime?: ChromeRuntime };

/** 停滞時に「読み込み中のまま」にならないよう、一定時間でタイムアウトさせる */
const CALL_TIMEOUT_MS = 20_000;
/** 画像付き投稿はアップロードに時間がかかるため長めにする */
const UPLOAD_TIMEOUT_MS = 60_000;
/** ログインはユーザーの操作待ちを含むため長めにする */
const LOGIN_TIMEOUT_MS = 5 * 60_000;

function runtimeApi(): ChromeRuntime {
  const c = globalThis as unknown as ChromeLike & { chrome?: ChromeLike };
  // Chrome の content script では chrome 名前空間は globalThis のプロパティ (globalThis.runtime ではない)
  const rt = c.runtime ?? c.chrome?.runtime;
  if (!rt || typeof rt.sendMessage !== "function") {
    throw new Error("chrome.runtime is unavailable in this context");
  }
  return rt;
}

export function apiCall<T>(
  method: ApiRequestMessage["method"],
  path: string,
  opts: { body?: unknown; multipart?: MultipartPayload } = {},
): Promise<ApiResult<T>> {
  const requestId = crypto.randomUUID();
  const runtime = runtimeApi();

  return new Promise((resolve) => {
    // Service Worker が起動していない/応答しない場合でも UI が固まらないようにする
    const timer = setTimeout(() => {
      resolve({
        ok: false,
        status: 0,
        message: "バックグラウンド応答なし (拡張を再読込してください: chrome://extensions の更新ボタン)",
      });
    }, opts.multipart?.file ? UPLOAD_TIMEOUT_MS : CALL_TIMEOUT_MS);
    const finish = (r: ApiResult<T>): void => {
      clearTimeout(timer);
      resolve(r);
    };
    try {
      runtime.sendMessage(
        {
          type: "api-request",
          requestId,
          method,
          path,
          body: opts.body,
          multipart: opts.multipart,
        },
        (response) => {
          if (chrome.runtime.lastError) {
            finish({
              ok: false,
              status: 0,
              message: chrome.runtime.lastError.message ?? "extension runtime error",
            });
            return;
          }
          const resp = response as ApiResponseMessage | undefined;
          if (!resp || resp.type !== "api-response" || resp.requestId !== requestId) {
            finish({ ok: false, status: 0, message: "malformed response from service worker" });
            return;
          }
          if (resp.networkError || resp.status === 0) {
            finish({
              ok: false,
              status: 0,
              message: `ネットワークエラー: ${resp.error ?? "APIに接続できません"}`,
            });
            return;
          }
          if (!resp.ok) {
            const err = errorOf(resp.data);
            finish({
              ok: false,
              status: resp.status,
              code: err?.code,
              message: err?.message ?? `HTTP ${resp.status}`,
            });
            return;
          }
          finish({ ok: true, status: resp.status, data: resp.data as T });
        },
      );
    } catch (e) {
      finish({
        ok: false,
        status: 0,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  });
}

function errorOf(data: unknown): ApiErrorResponse["error"] | undefined {
  if (typeof data === "object" && data !== null && "error" in data) {
    const err = (data as { error?: unknown }).error;
    if (
      typeof err === "object" &&
      err !== null &&
      typeof (err as { code?: unknown }).code === "string" &&
      typeof (err as { message?: unknown }).message === "string"
    ) {
      const e = err as { code: string; message: string };
      return { code: e.code, message: e.message };
    }
  }
  return undefined;
}

// ---- ログイン / ログアウト (background 経由) ----

export type AuthResult =
  | { ok: true; user: ApiUser }
  | { ok: false; message: string };

function authCall(type: AuthRequestMessage["type"]): Promise<AuthResult> {
  const requestId = crypto.randomUUID();
  const runtime = runtimeApi();
  const timeoutMs = type === "auth-login" ? LOGIN_TIMEOUT_MS : CALL_TIMEOUT_MS;

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ ok: false, message: "バックグラウンド応答なし (拡張を再読込してください)" });
    }, timeoutMs);
    const finish = (r: AuthResult): void => {
      clearTimeout(timer);
      resolve(r);
    };
    try {
      runtime.sendMessage({ type, requestId }, (response) => {
        if (chrome.runtime.lastError) {
          finish({
            ok: false,
            message: chrome.runtime.lastError.message ?? "extension runtime error",
          });
          return;
        }
        const resp = response as AuthResponseMessage | undefined;
        if (!resp || resp.type !== "auth-response" || resp.requestId !== requestId) {
          finish({ ok: false, message: "malformed response from service worker" });
          return;
        }
        if (!resp.ok || (type === "auth-login" && !resp.user)) {
          finish({ ok: false, message: resp.error ?? "ログインに失敗しました" });
          return;
        }
        finish({ ok: true, user: resp.user as ApiUser });
      });
    } catch (e) {
      finish({ ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  });
}

/** Discordログインを開始する (background が launchWebAuthFlow を実行する) */
export function authLogin(): Promise<AuthResult> {
  return authCall("auth-login");
}

/** ログアウトする (background がサーバー失効とセッション削除を行う) */
export async function authLogout(): Promise<void> {
  // ログアウト応答に user は含まれないため、成否は問わない
  await authCall("auth-logout").catch(() => undefined);
}

// ---- 高レベルAPIラッパー ----

export type ReviewListResult = ApiResult<ApiReviewsResponse>;
export type SummaryResult = ApiResult<ApiSummaryResponse>;
export type MineResult = ApiResult<ApiMineResponse>;
export type MutationResult = ApiResult<
  { review: ApiMineResponse["review"] } & { created?: boolean } | { ok: true } | Record<string, unknown>
>;

export const api = {
  list(itemId: number, page: number, sort: ReviewSort = "newest"): Promise<ReviewListResult> {
    return apiCall<ApiReviewsResponse>(
      "GET",
      `/v1/items/${itemId}/reviews?page=${page}&sort=${sort}`,
    );
  },
  summary(itemId: number): Promise<SummaryResult> {
    return apiCall<ApiSummaryResponse>("GET", `/v1/items/${itemId}/summary`);
  },
  /** 自分のレビュー (要ログイン。未ログイン時は呼ばないこと) */
  mine(itemId: number): Promise<MineResult> {
    return apiCall<ApiMineResponse>("GET", `/v1/items/${itemId}/mine`);
  },
  /** 自分のプロフィールと統計 (要ログイン) */
  me(): Promise<ApiResult<ApiMeResponse>> {
    return apiCall<ApiMeResponse>("GET", "/v1/me");
  },
  /** 自分のレビュー一覧 (要ログイン) */
  myReviews(page: number): Promise<ReviewListResult> {
    return apiCall<ApiReviewsResponse>("GET", `/v1/me/reviews?page=${page}`);
  },
  shopSummary(shop: string): Promise<SummaryResult> {
    return apiCall<ApiSummaryResponse>("GET", `/v1/shops/${shop}/summary`);
  },
  /** 一覧ページのカード用バッチ集計 (最大50件/リクエスト) */
  ratings(ids: number[]): Promise<ApiResult<ApiRatingsResponse>> {
    return apiCall<ApiRatingsResponse>("GET", `/v1/items/ratings?ids=${ids.join(",")}`);
  },
  shopList(shop: string, page: number, sort: ReviewSort = "newest"): Promise<ReviewListResult> {
    return apiCall<ApiReviewsResponse>(
      "GET",
      `/v1/shops/${shop}/reviews?page=${page}&sort=${sort}`,
    );
  },
  /** 表示名の変更。null / 空文字で Discord の名前に戻る */
  updateDisplayName(displayName: string | null): Promise<ApiResult<ApiUpdateMeResponse>> {
    return apiCall<ApiUpdateMeResponse>("PATCH", "/v1/me", { body: { displayName } });
  },
  /** リアクションのトグル (要ログイン)。応答はトグル後の集計 */
  react(reviewId: number, emoji: string): Promise<ApiResult<ApiReactionsResponse>> {
    return apiCall<ApiReactionsResponse>("POST", `/v1/reviews/${reviewId}/reactions`, {
      body: { emoji },
    });
  },
  /**
   * レビュー投稿 (multipart/form-data)。
   * 画像ファイルは base64 化して background へ渡し、background が FormData を再構成する。
   */
  async post(
    itemId: number,
    input: {
      rating: number;
      body: string;
      shop?: string | null;
      image?: File | null;
    },
  ): Promise<MutationResult> {
    const fields: Record<string, string> = {
      rating: String(input.rating),
      body: input.body,
    };
    if (input.shop) fields.shop = input.shop;
    const multipart = await buildMultipartPayload(
      fields,
      input.image ? { fieldName: "image", file: input.image } : null,
    );
    return apiCall("POST", `/v1/items/${itemId}/reviews`, { multipart });
  },
  /** レビュー編集 (multipart/form-data)。removeImage で添付画像を削除する */
  async patch(
    reviewId: number,
    input: {
      rating: number;
      body: string;
      shop?: string | null;
      image?: File | null;
      removeImage?: boolean;
    },
  ): Promise<MutationResult> {
    const fields: Record<string, string> = {
      rating: String(input.rating),
      body: input.body,
    };
    if (input.shop) fields.shop = input.shop;
    if (input.removeImage && !input.image) fields.removeImage = "true";
    const multipart = await buildMultipartPayload(
      fields,
      input.image ? { fieldName: "image", file: input.image } : null,
    );
    return apiCall("PATCH", `/v1/reviews/${reviewId}`, { multipart });
  },
  remove(reviewId: number): Promise<MutationResult> {
    return apiCall("DELETE", `/v1/reviews/${reviewId}`);
  },
  report(reviewId: number): Promise<MutationResult> {
    return apiCall("POST", `/v1/reviews/${reviewId}/report`, { body: {} });
  },
};
