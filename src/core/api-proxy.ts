import { API_ORIGIN } from "../shared/config";
import { multipartPayloadToFormData } from "../shared/multipart";
import type { ApiRequestMessage, ApiResponseMessage, ApiUser } from "../shared/types";
import type { AuthSession } from "./auth";
import { normalizeApiUser } from "./review";

/**
 * Service Worker 側のAPIプロキシ本体。
 * background.ts から切り出して、fetch / セッション操作を差し替えてテストできる形にした。
 *
 * - ログイン中は公開GET (一覧等) にも Bearer を付ける
 *   (リアクションの reacted 表示のため)。未ログイン時は付けない
 * - 無効トークンで公開閲覧が落ちないのはサーバー側保証だが、万一 401 が
 *   返ったらセッションを破棄して未認証で1回だけ再試行する
 * - multipart は直列化ペイロードから FormData を再構成する
 * - /v1/me の取得・表示名変更の応答で保存中セッションの user を同期する
 */

export type ApiProxyDeps = {
  getSession: () => Promise<AuthSession | null>;
  clearSession: () => Promise<void>;
  updateSessionUser: (user: ApiUser) => Promise<void>;
  fetchFn?: typeof fetch;
};

/** 認証が必須のリクエストかどうか (公開GETは false) */
export function requiresAuth(method: string, pathname: string): boolean {
  if (method !== "GET") return true;
  return pathname === "/v1/me" || pathname.startsWith("/v1/me/") || pathname.endsWith("/mine");
}

function errorResponse(
  requestId: string,
  error: string,
): ApiResponseMessage {
  return {
    type: "api-response",
    requestId,
    ok: false,
    status: 0,
    data: null,
    networkError: true,
    error,
  };
}

export async function handleApiRequest(
  msg: ApiRequestMessage,
  deps: ApiProxyDeps,
): Promise<ApiResponseMessage> {
  const requestId = msg.requestId;
  const fetchFn = deps.fetchFn ?? fetch;
  let url: URL;
  try {
    url = new URL(msg.path, API_ORIGIN);
  } catch {
    return errorResponse(requestId, "invalid path");
  }
  if (url.origin !== API_ORIGIN) {
    // API オリジン以外へのリクエストは開いていない
    return errorResponse(requestId, "disallowed origin");
  }

  const authRequired = requiresAuth(msg.method, url.pathname);
  const session = await deps.getSession().catch(() => null);

  const doFetch = async (withAuth: boolean): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (withAuth && session) {
      headers["authorization"] = `Bearer ${session.token}`;
    }
    let body: BodyInit | undefined;
    if (msg.multipart) {
      // content-type は fetch が boundary 付きで自動設定する
      body = multipartPayloadToFormData(msg.multipart);
    } else if (msg.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(msg.body);
    }
    return fetchFn(url, {
      method: msg.method,
      headers,
      body,
      cache: "no-cache",
      mode: "cors",
    });
  };

  try {
    let res = await doFetch(session !== null);
    if (res.status === 401 && session) {
      // サーバー側で失効しているセッションは破棄して未ログイン状態に戻す
      await deps.clearSession().catch(() => undefined);
      if (!authRequired && msg.method === "GET") {
        // 公開閲覧は未認証で再試行して壊さない
        res = await doFetch(false);
      }
    }
    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        data = text;
      }
    }
    if (res.ok && session && url.pathname === "/v1/me" && (msg.method === "GET" || msg.method === "PATCH")) {
      // 表示名変更・プロフィール取得の結果を保存中セッションにも反映する
      const user = normalizeApiUser(
        typeof data === "object" && data !== null
          ? (data as { user?: unknown }).user
          : null,
      );
      if (user) {
        await deps.updateSessionUser(user).catch(() => undefined);
      }
    }
    return { type: "api-response", requestId, ok: res.ok, status: res.status, data };
  } catch (e) {
    return errorResponse(requestId, e instanceof Error ? e.message : String(e));
  }
}
