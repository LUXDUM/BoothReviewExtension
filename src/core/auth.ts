import { API_ORIGIN } from "../shared/config";
import type { ApiExchangeResponse, ApiUser } from "../shared/types";
import { normalizeApiUser } from "./review";

/**
 * Discord OAuth ログインとセッション管理。
 *
 * - ログインは chrome.identity.launchWebAuthFlow でサーバーの
 *   /auth/discord/start を開き、戻りURLの code を /v1/auth/exchange で
 *   セッショントークンに交換する (Discord のトークン自体は拡張に来ない)
 * - セッション (token / user / expiresAt) は chrome.storage.local に保存する
 * - 旧・匿名ID (anonId) はログイン時に削除する
 */

export type AuthSession = {
  token: string;
  user: ApiUser;
  expiresAt: string;
};

const SESSION_KEY = "authSession";
/** 旧仕様の匿名ID。残っていれば削除する */
const LEGACY_ANON_ID_KEY = "anonId";

// ---- 純粋ロジック (テスト対象) ----

/** ログイン開始URLを組み立てる */
export function buildLoginUrl(apiOrigin: string, redirectUri: string, state: string): string {
  const url = new URL("/auth/discord/start", apiOrigin);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

export type AuthRedirectResult =
  | { ok: true; code: string }
  | { ok: false; error: string };

/** launchWebAuthFlow の戻りURLから code を取り出し、state を検証する */
export function parseAuthRedirect(redirectUrl: string, expectedState: string): AuthRedirectResult {
  let url: URL;
  try {
    url = new URL(redirectUrl);
  } catch {
    return { ok: false, error: "ログインの戻りURLが不正です" };
  }
  const error = url.searchParams.get("error");
  if (error) {
    return { ok: false, error: `Discordログインが完了しませんでした (${error})` };
  }
  const state = url.searchParams.get("state");
  if (!state || state !== expectedState) {
    return { ok: false, error: "ログインの state が一致しません" };
  }
  const code = url.searchParams.get("code");
  if (!code) {
    return { ok: false, error: "ログインコードが返ってきませんでした" };
  }
  return { ok: true, code };
}

export function isValidSession(value: unknown): value is AuthSession {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Partial<AuthSession>;
  if (typeof s.token !== "string" || s.token.length === 0) return false;
  if (typeof s.expiresAt !== "string" || Number.isNaN(Date.parse(s.expiresAt))) return false;
  return normalizeApiUser(s.user) !== null;
}

/** 保存済みセッション等を新契約の user 形に正規化して返す。不正なら null */
export function normalizeSession(value: unknown): AuthSession | null {
  if (!isValidSession(value)) return null;
  const user = normalizeApiUser(value.user);
  if (!user) return null;
  return { token: value.token, user, expiresAt: value.expiresAt };
}

/** 期限切れ (expiresAt <= now) かどうか。不正な日時は期限切れ扱い */
export function isSessionExpired(session: AuthSession, now: Date = new Date()): boolean {
  const expires = Date.parse(session.expiresAt);
  return Number.isNaN(expires) || expires <= now.getTime();
}

// ---- chrome API の最小型 ----

type ChromeStorageLocal = {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
};

type ChromeIdentity = {
  getRedirectURL(path?: string): string;
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
};

type ChromeLike = {
  storage?: { local: ChromeStorageLocal };
  identity?: ChromeIdentity;
};

function chromeLike(): ChromeLike {
  const c = globalThis as unknown as ChromeLike & { chrome?: ChromeLike };
  // Chrome では chrome 名前空間は globalThis のプロパティ
  return c.chrome ?? c;
}

function storageLocal(): ChromeStorageLocal {
  const storage = chromeLike().storage;
  if (!storage || typeof storage.local?.get !== "function") {
    throw new Error("chrome.storage.local is unavailable in this context");
  }
  return storage.local;
}

function identityApi(): ChromeIdentity {
  const identity = chromeLike().identity;
  if (!identity || typeof identity.launchWebAuthFlow !== "function") {
    throw new Error("chrome.identity is unavailable in this context");
  }
  return identity;
}

// ---- セッション保存 ----

/** 保存済みセッションを返す。無い・不正・期限切れなら null (期限切れは削除する) */
export async function getSession(): Promise<AuthSession | null> {
  const storage = storageLocal();
  const got = await storage.get([SESSION_KEY, LEGACY_ANON_ID_KEY]);
  if (LEGACY_ANON_ID_KEY in got) {
    await storage.remove(LEGACY_ANON_ID_KEY);
  }
  const session = normalizeSession(got[SESSION_KEY]);
  if (!session) return null;
  if (isSessionExpired(session)) {
    await storage.remove(SESSION_KEY);
    return null;
  }
  return session;
}

/** ログイン中ユーザーのみ返す (トークンを呼び出し側へ渡さない用途) */
export async function getCurrentUser(): Promise<ApiUser | null> {
  const session = await getSession();
  return session?.user ?? null;
}

export async function saveSession(session: AuthSession): Promise<void> {
  const storage = storageLocal();
  const normalized = normalizeSession(session) ?? session;
  await storage.set({ [SESSION_KEY]: normalized });
  await storage.remove(LEGACY_ANON_ID_KEY);
}

export async function clearSession(): Promise<void> {
  const storage = storageLocal();
  await storage.remove([SESSION_KEY, LEGACY_ANON_ID_KEY]);
}

/**
 * 保存中セッションの user 情報だけを差し替える (表示名変更・/v1/me 取得後の同期用)。
 * セッションが無ければ何もしない。
 */
export async function updateSessionUser(user: ApiUser): Promise<void> {
  const normalized = normalizeApiUser(user);
  if (!normalized) return;
  const session = await getSession().catch(() => null);
  if (!session) return;
  await saveSession({ ...session, user: normalized });
}

// ---- ログイン / ログアウト ----

/**
 * Discord OAuth ログインを実行し、セッションを保存して返す。
 * Service Worker とポップアップの両方から呼べる (content script からは
 * background 経由で呼ぶこと)。
 */
export async function login(): Promise<AuthSession> {
  const identity = identityApi();
  const redirectUri = identity.getRedirectURL("discord");
  const state = crypto.randomUUID();
  const url = buildLoginUrl(API_ORIGIN, redirectUri, state);

  const redirectUrl = await identity.launchWebAuthFlow({ url, interactive: true });
  if (!redirectUrl) {
    throw new Error("Discordログインがキャンセルされました");
  }
  const parsed = parseAuthRedirect(redirectUrl, state);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }

  const res = await fetch(`${API_ORIGIN}/v1/auth/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: parsed.code }),
  });
  const data = (await res.json().catch(() => null)) as ApiExchangeResponse | null;
  if (!res.ok || !data || typeof data.token !== "string" || !data.user) {
    throw new Error(`ログインに失敗しました (HTTP ${res.status})`);
  }
  const session = normalizeSession({
    token: data.token,
    user: data.user,
    expiresAt: data.expiresAt,
  });
  if (!session) {
    throw new Error("ログイン応答が不正です");
  }
  await saveSession(session);
  return session;
}

/**
 * ログアウトする。サーバー側の失効を試みたうえで、結果によらず
 * ローカルのセッションは必ず削除する。
 */
export async function logout(): Promise<void> {
  const session = await getSession().catch(() => null);
  try {
    if (session) {
      await fetch(`${API_ORIGIN}/v1/auth/logout`, {
        method: "POST",
        headers: { authorization: `Bearer ${session.token}` },
      });
    }
  } catch {
    // ネットワークエラーでもローカルログアウトは進める
  } finally {
    await clearSession();
  }
}
