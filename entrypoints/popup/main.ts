import { API_ORIGIN } from "../../src/shared/config";
import type { ApiMeResponse, ApiReview, ApiReviewsResponse, ApiUser } from "../../src/shared/types";
import { clearSession, getSession, login, logout, type AuthSession } from "../../src/core/auth";

/**
 * 拡張ポップアップ。
 * - 未ログイン: ログイン画面 (説明 + Discordでログインボタン)
 * - ログイン中: プロフィール画面 (アバター、表示名、@username、件数、自分のレビュー、ログアウト)
 * host_permissions があるため API へ直接 fetch する。ログイン自体は auth.ts を共用する。
 */

const app = document.getElementById("app") as HTMLElement;

let session: AuthSession | null = null;
let page = 1;
let totalPages = 1;

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function btn(cls: string, text: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = cls;
  b.textContent = text;
  b.type = "button";
  return b;
}

function stars(rating: number): string {
  return "★".repeat(rating) + "☆".repeat(5 - rating);
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
}

async function fetchJson<T>(path: string): Promise<T> {
  if (!session) throw new Error("未ログインです");
  const res = await fetch(`${API_ORIGIN}${path}`, {
    headers: { authorization: `Bearer ${session.token}` },
    cache: "no-cache",
  });
  if (res.status === 401) {
    await clearSession();
    session = null;
    throw new Error("ログインの有効期限が切れました。再度ログインしてください。");
  }
  if (!res.ok) {
    throw new Error(`APIエラー (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

// ---- ログイン画面 ----

function renderLogin(message?: string, isError = false): void {
  const title = el("h1", undefined, "BOOTH レビュー");
  const note = el(
    "p",
    "note",
    "レビューの閲覧はログインなしでできます。投稿・編集・通報には Discord ログインが必要です。投稿には Discord アカウントの表示名とアイコンが表示されます。",
  );
  const loginBtn = btn("button login-button", "Discordでログイン");
  const status = el("div", isError ? "status error" : "status", message ?? "");

  loginBtn.addEventListener("click", async () => {
    loginBtn.disabled = true;
    status.className = "status";
    status.textContent = "Discordログイン画面を開いています…";
    try {
      session = await login();
      page = 1;
      await renderProfile();
    } catch (e) {
      loginBtn.disabled = false;
      status.className = "status error";
      status.textContent = e instanceof Error ? e.message : String(e);
    }
  });

  app.replaceChildren(title, note, loginBtn, status);
}

// ---- プロフィール画面 ----

function renderReviewItem(review: ApiReview): HTMLLIElement {
  const li = el("li", "review-item") as HTMLLIElement;
  const head = el("div", "review-head");
  head.append(
    el("span", "stars", stars(review.rating)),
    el("time", "date", formatDate(review.createdAt)),
  );
  const body = el("div", "body", review.body);
  li.append(head, body);
  if (review.itemId !== undefined) {
    const link = document.createElement("a");
    link.className = "item-link";
    link.href = `https://booth.pm/ja/items/${review.itemId}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "商品ページへ ↗";
    li.append(link);
  }
  return li;
}

async function renderProfile(): Promise<void> {
  if (!session) {
    renderLogin();
    return;
  }
  app.replaceChildren(el("div", "note", "プロフィールを読み込み中…"));

  let me: ApiMeResponse;
  let reviews: ApiReviewsResponse;
  try {
    [me, reviews] = await Promise.all([
      fetchJson<ApiMeResponse>("/v1/me"),
      fetchJson<ApiReviewsResponse>(`/v1/me/reviews?page=${page}`),
    ]);
  } catch (e) {
    renderLogin(e instanceof Error ? e.message : String(e), true);
    return;
  }
  totalPages = Math.max(1, reviews.totalPages);
  const user: ApiUser = me.user;
  if (session) session = { ...session, user };

  const head = el("div", "profile-head");
  if (user.avatarUrl) {
    const img = document.createElement("img");
    img.className = "avatar";
    img.src = user.avatarUrl;
    img.alt = user.displayName;
    img.width = 48;
    img.height = 48;
    img.referrerPolicy = "no-referrer";
    head.append(img);
  }
  const names = el("div");
  names.append(
    el("div", "profile-name", user.displayName),
    el("div", "profile-username", `@${user.username}`),
  );
  head.append(names);

  const stats = el(
    "div",
    "stats",
    me.stats.reviewCount === 0
      ? "まだレビューを投稿していません"
      : `レビュー ${me.stats.reviewCount}件 / 平均 ★ ${me.stats.averageRating ?? "-"}`,
  );

  const list = el("ol", "review-list") as HTMLOListElement;
  if (reviews.reviews.length === 0) {
    list.append(el("li", "review-item", "投稿したレビューはありません"));
  } else {
    list.replaceChildren(...reviews.reviews.map(renderReviewItem));
  }

  const moreWrap = el("div", "more-wrap");
  if (page < totalPages) {
    const more = btn("button more-button", "もっと見る");
    more.addEventListener("click", () => {
      page += 1;
      void renderProfile();
    });
    moreWrap.append(more);
  }

  const logoutBtn = btn("button logout-button", "ログアウト");
  logoutBtn.addEventListener("click", async () => {
    logoutBtn.disabled = true;
    await logout();
    session = null;
    page = 1;
    renderLogin("ログアウトしました");
  });

  app.replaceChildren(
    head,
    stats,
    el("div", "section-title", "自分のレビュー"),
    list,
    moreWrap,
    logoutBtn,
  );
}

// ---- 起動 ----

void (async () => {
  session = await getSession().catch(() => null);
  if (session) {
    await renderProfile();
  } else {
    renderLogin();
  }
})();
