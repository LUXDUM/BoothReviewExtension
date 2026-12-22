/** API DTO / メッセージ型の共有定義 */

/** Discord OAuth でログインしたユーザー */
export type ApiUser = {
  id: number | string;
  discordId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
};

/**
 * 公開レビューの作者表示。
 * 旧・匿名レビューは username / avatarUrl が null で、displayName のみ表示する。
 */
export type ApiAuthor = {
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
};

export type ApiReview = {
  id: number;
  author?: ApiAuthor;
  /** ショップ集計・自分のレビュー一覧でのみ付く */
  itemId?: number;
  rating: number;
  body: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiReviewsResponse = {
  reviews: ApiReview[];
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
};

export type ApiSummaryResponse = {
  count: number;
  average: number | null;
};

/** GET /v1/items/ratings?ids=... の応答。レビューが無い item は含まれない */
export type ApiRatingsResponse = {
  ratings: Record<string, ApiSummaryResponse>;
};

export type ApiMineResponse = {
  review: ApiReview | null;
};

/** POST /v1/auth/exchange の応答 */
export type ApiExchangeResponse = {
  token: string;
  expiresAt: string;
  user: ApiUser;
};

/** GET /v1/me の応答 */
export type ApiMeResponse = {
  user: ApiUser;
  stats: {
    reviewCount: number;
    averageRating: number | null;
  };
};

export type ApiErrorResponse = {
  error: {
    code: string;
    message: string;
    retryAfterSeconds?: number;
  };
};

/** Content Script → Service Worker のメッセージ型 */
export type ApiRequestMessage = {
  type: "api-request";
  requestId: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
};

/** ログイン・ログアウトは Service Worker 側で identity API を使って処理する */
export type AuthRequestMessage =
  | { type: "auth-login"; requestId: string }
  | { type: "auth-logout"; requestId: string };

export type ExtensionRequestMessage = ApiRequestMessage | AuthRequestMessage;

export type ApiResponseMessage = {
  type: "api-response";
  requestId: string;
  ok: boolean;
  status: number;
  data: unknown;
  networkError?: true;
  error?: string;
};

export type AuthResponseMessage = {
  type: "auth-response";
  requestId: string;
  ok: boolean;
  /** ログイン成功時のみ。トークン自体は content script へ渡さない */
  user?: ApiUser;
  expiresAt?: string;
  error?: string;
};
