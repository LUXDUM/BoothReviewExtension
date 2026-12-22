import { API_ORIGIN } from "../src/shared/config";
import type {
  ApiRequestMessage,
  ApiResponseMessage,
  AuthResponseMessage,
  ExtensionRequestMessage,
} from "../src/shared/types";
import { clearSession, getSession, login, logout } from "../src/core/auth";

/**
 * Service Worker (background)。
 * - Content Script から fetch を切り離すためのプロキシ (ページの CSP / CORS 回避)
 * - 保存済みセッションのトークンを Authorization: Bearer として自動付与する
 * - Discord ログイン (chrome.identity) とログアウトの実行
 *
 * API 以外の通信は一切行わない。BOOTH 本体にも送信しない。
 */

declare const defineBackground: (cb: () => void) => unknown;

export default defineBackground(() => {
  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse): boolean => {
      if (typeof message !== "object" || message === null) return false;
      const msg = message as Partial<ExtensionRequestMessage>;
      if (typeof msg.requestId !== "string") return false;
      const requestId = msg.requestId;

      if (msg.type === "api-request") {
        handleApiRequest(msg as ApiRequestMessage)
          .then((response: ApiResponseMessage) => sendResponse(response))
          .catch(() => {
            sendResponse({
              type: "api-response",
              requestId,
              ok: false,
              status: 0,
              data: null,
              networkError: true,
              error: "background handler failed",
            } satisfies ApiResponseMessage);
          });
        return true; // sendResponse は非同期
      }

      if (msg.type === "auth-login" || msg.type === "auth-logout") {
        handleAuthRequest(msg.type, requestId)
          .then((response: AuthResponseMessage) => sendResponse(response))
          .catch((e: unknown) => {
            sendResponse({
              type: "auth-response",
              requestId,
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            } satisfies AuthResponseMessage);
          });
        return true;
      }

      return false;
    },
  );
});

async function handleAuthRequest(
  type: "auth-login" | "auth-logout",
  requestId: string,
): Promise<AuthResponseMessage> {
  if (type === "auth-logout") {
    await logout();
    return { type: "auth-response", requestId, ok: true };
  }
  const session = await login();
  // トークン自体は content script へ渡さない
  return {
    type: "auth-response",
    requestId,
    ok: true,
    user: session.user,
    expiresAt: session.expiresAt,
  };
}

/**
 * 認証が必要なリクエストかどうか。
 * 公開GET (一覧・集計・ratings) には期限切れトークンを付けないことで、
 * 未ログインでも閲覧が壊れないようにする。
 */
function requiresAuth(method: string, pathname: string): boolean {
  if (method !== "GET") return true;
  return pathname === "/v1/me" || pathname.startsWith("/v1/me/") || pathname.endsWith("/mine");
}

async function handleApiRequest(msg: ApiRequestMessage): Promise<ApiResponseMessage> {
  const requestId = msg.requestId;
  let url: URL;
  try {
    url = new URL(msg.path, API_ORIGIN);
    if (url.origin !== API_ORIGIN) {
      // API オリジン以外へのリクエストは開いていない
      return {
        type: "api-response",
        requestId,
        ok: false,
        status: 0,
        data: null,
        networkError: true,
        error: "disallowed origin",
      };
    }
  } catch {
    return {
      type: "api-response",
      requestId,
      ok: false,
      status: 0,
      data: null,
      networkError: true,
      error: "invalid path",
    };
  }

  const headers: Record<string, string> = {};
  const authRequired = requiresAuth(msg.method, url.pathname);
  if (authRequired) {
    const session = await getSession().catch(() => null);
    if (session) {
      headers["authorization"] = `Bearer ${session.token}`;
    }
  }
  if (msg.body !== undefined) {
    headers["content-type"] = "application/json";
  }

  try {
    const res = await fetch(url, {
      method: msg.method,
      headers,
      body: msg.body !== undefined ? JSON.stringify(msg.body) : undefined,
      // 公開 GET のキャッシュは max-age=60 とヘッダー指定でブラウザに任せる
      // (Service Worker fetch では既定のキャッシュ挙動を明示したいので no-cache)
      cache: "no-cache",
      mode: "cors",
    });
    if (res.status === 401 && authRequired) {
      // サーバー側で失効しているセッションは破棄して未ログイン状態に戻す
      await clearSession().catch(() => undefined);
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
    return { type: "api-response", requestId, ok: res.ok, status: res.status, data };
  } catch (e) {
    return {
      type: "api-response",
      requestId,
      ok: false,
      status: 0,
      data: null,
      networkError: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
