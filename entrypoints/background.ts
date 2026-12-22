import type {
  ApiRequestMessage,
  ApiResponseMessage,
  AuthResponseMessage,
  ExtensionRequestMessage,
} from "../src/shared/types";
import { handleApiRequest } from "../src/core/api-proxy";
import {
  clearSession,
  getSession,
  login,
  logout,
  updateSessionUser,
} from "../src/core/auth";

/**
 * Service Worker (background)。
 * - Content Script から fetch を切り離すためのプロキシ (ページの CSP / CORS 回避)
 * - 保存済みセッションのトークンを Authorization: Bearer として自動付与する
 *   (ログイン中は公開GETにも付け、リアクションの reacted を取得する)
 * - multipart は直列化ペイロードから FormData を再構成して送る
 * - Discord ログイン (chrome.identity) とログアウトの実行
 *
 * API 以外の通信は一切行わない。BOOTH 本体にも送信しない。
 * トークンは content script へ渡さない。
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
        handleApiRequest(msg as ApiRequestMessage, {
          getSession,
          clearSession,
          updateSessionUser,
        })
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
