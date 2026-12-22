/** API DTO / メッセージ型の共有定義 */

/** Discord OAuth でログインしたユーザー (/v1/me・exchange の user) */
export type ApiUser = {
  id: number | string;
  /** 実際に表示される名前 (customDisplayName があればそれ、無ければ Discord の名前) */
  displayName: string;
  avatarUrl: string | null;
  /** ユーザーが設定した表示名。未設定 (Discord の名前を使用) なら null */
  customDisplayName: string | null;
};

/** 公開レビューの作者表示 */
export type ApiAuthor = {
  displayName: string;
  avatarUrl: string | null;
};

/** レビューへのリアクション集計。count > 0 のものだけが許可セット順で返る */
export type ApiReaction = {
  emoji: string;
  count: number;
  /** ログイン中ユーザーが付けているか (未ログイン時は false) */
  reacted: boolean;
};

/** レビュー添付画像。url は相対パス ("/v1/images/<imageId>") */
export type ApiReviewImage = {
  id: number;
  url: string;
};

export type ApiReview = {
  id: number;
  author?: ApiAuthor;
  /** ショップ集計・自分のレビュー一覧でのみ付く */
  itemId?: number;
  rating: number;
  body: string;
  /** 添付画像 (最大3枚)。編集時の keepImageIds はこの id を使う */
  images: ApiReviewImage[];
  /** 添付画像URLの相対パス配列 (images[].url と同内容) */
  imageUrls: string[];
  reactions: ApiReaction[];
  createdAt: string;
  updatedAt: string;
};

/** レビュー一覧の並び順 */
export type ReviewSort = "newest" | "rating_desc" | "rating_asc";

export type ApiReviewsResponse = {
  reviews: ApiReview[];
  /**
   * 商品レビュー一覧でのみ付く自分のレビュー。
   * reviews 配列と total からは除外され、どのページでも返る。
   * 未ログイン・未投稿なら null。
   */
  myReview?: ApiReview | null;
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

/** 投稿・編集の応答 */
export type ApiReviewResponse = {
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

/** PATCH /v1/me の応答 */
export type ApiUpdateMeResponse = {
  user: ApiUser;
};

/** POST /v1/reviews/:id/reactions の応答 (トグル後の集計) */
export type ApiReactionsResponse = {
  reactions: ApiReaction[];
};

export type ApiErrorResponse = {
  error: {
    code: string;
    message: string;
    retryAfterSeconds?: number;
  };
};

/**
 * multipart/form-data を content script → background 間で受け渡すための直列化形式。
 * chrome.runtime.sendMessage は FormData / File をそのまま運べないため、
 * ファイルは base64 文字列にして送り、background 側で FormData を再構成する。
 */
export type MultipartFilePart = {
  name: string;
  filename: string;
  contentType: string;
  /** ファイル内容の base64 (data URL ではなく素の base64) */
  dataBase64: string;
};

export type MultipartPayload = {
  fields: Record<string, string>;
  /** 同名フィールド (image) の複数ファイルも順序どおり保持する */
  files?: MultipartFilePart[];
};

/** Content Script → Service Worker のメッセージ型 */
export type ApiRequestMessage = {
  type: "api-request";
  requestId: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  /** JSON ボディ (multipart 指定時は使わない) */
  body?: unknown;
  /** multipart/form-data ボディ。指定時は body より優先する */
  multipart?: MultipartPayload;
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
