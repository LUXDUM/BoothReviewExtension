import { API_ORIGIN, PRIVACY_POLICY_URL } from "../../src/shared/config";
import { buildStars } from "../../src/ui/stars";
import type {
  ApiMeResponse,
  ApiReaction,
  ApiReactionsResponse,
  ApiReview,
  ApiReviewsResponse,
  ApiUpdateMeResponse,
  ApiUser,
} from "../../src/shared/types";
import {
  clearSession,
  getSession,
  login,
  logout,
  saveSession,
  type AuthSession,
} from "../../src/core/auth";
import {
  getReviewImages,
  resolveImageUrl,
  validateDisplayNameInput,
} from "../../src/core/review";
import { buildReactionRow } from "../../src/ui/reactions";

/**
 * 拡張ポップアップ。
 * - 未ログイン: ログイン画面 (Discordでログインボタン)
 * - ログイン中: プロフィール画面 (アバター、表示名の編集、件数、自分のレビュー、ログアウト)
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

function privacyFooter(): HTMLElement {
  const footer = el("div", "footer");
  const link = document.createElement("a");
  link.className = "privacy-link";
  link.href = PRIVACY_POLICY_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "プライバシーポリシー";
  footer.append(link);
  return footer;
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

async function fetchJson<T>(
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<T> {
  if (!session) throw new Error("未ログインです");
  const res = await fetch(`${API_ORIGIN}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      authorization: `Bearer ${session.token}`,
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    cache: "no-cache",
  });
  if (res.status === 401) {
    await clearSession();
    session = null;
    throw new Error("ログインの有効期限が切れました。再度ログインしてください。");
  }
  const data = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string } })
    | null;
  if (!res.ok) {
    throw new Error(data?.error?.message ?? `APIエラー (HTTP ${res.status})`);
  }
  return data as T;
}

/** 保存中セッションの user 情報を最新に同期する */
async function syncSessionUser(user: ApiUser): Promise<void> {
  if (!session) return;
  session = { ...session, user };
  await saveSession(session).catch(() => undefined);
}

// ---- ログイン画面 ----

function renderLogin(message?: string, isError = false): void {
  const title = el("h1", undefined, "BOOTH レビュー");
  const loginBtn = btn("button button-block login-button", "Discordでログイン");
  const status = el("div", isError ? "status error" : "status", message ?? "");

  loginBtn.addEventListener("click", async () => {
    loginBtn.disabled = true;
    status.className = "status";
    status.textContent = "ログイン中…";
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

  app.replaceChildren(title, loginBtn, status, privacyFooter());
}

// ---- プロフィール画面 ----

/** 表示名の編集欄 */
function buildDisplayNameEditor(user: ApiUser, nameEl: HTMLElement): HTMLElement {
  const wrap = el("div", "name-editor");
  const label = el("div", "field-label", "表示名");
  const row = el("div", "name-row");
  const input = document.createElement("input");
  input.className = "input";
  input.type = "text";
  input.value = user.customDisplayName ?? "";
  input.placeholder = user.customDisplayName ? "" : user.displayName;
  input.setAttribute("aria-label", "表示名");
  const saveBtn = btn("button", "保存する");
  row.append(input, saveBtn);
  const help = el("div", "field-help", "32文字まで");
  const status = el("div", "field-status");
  wrap.append(label, row, help, status);

  const save = async (): Promise<void> => {
    const validation = validateDisplayNameInput(input.value);
    if (!validation.ok) {
      status.className = "field-status error";
      status.textContent = validation.message;
      return;
    }
    saveBtn.disabled = true;
    input.disabled = true;
    status.className = "field-status";
    status.textContent = "保存しています…";
    try {
      const res = await fetchJson<ApiUpdateMeResponse>("/v1/me", {
        method: "PATCH",
        body: { displayName: validation.value },
      });
      await syncSessionUser(res.user);
      nameEl.textContent = res.user.displayName;
      input.value = res.user.customDisplayName ?? "";
      input.placeholder = res.user.customDisplayName ? "" : res.user.displayName;
      status.textContent = "表示名を保存しました";
    } catch (e) {
      if (!session) {
        renderLogin(e instanceof Error ? e.message : String(e), true);
        return;
      }
      status.className = "field-status error";
      status.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      saveBtn.disabled = false;
      input.disabled = false;
    }
  };
  saveBtn.addEventListener("click", () => void save());
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void save();
  });
  return wrap;
}

function renderReviewItem(
  review: ApiReview,
  onError: (message: string) => void,
): HTMLLIElement {
  const li = el("li", "review-item") as HTMLLIElement;
  const head = el("div", "review-head");
  head.append(
    el("span", "stars", stars(review.rating)),
    el("time", "date", formatDate(review.createdAt)),
  );
  const body = el("div", "body", review.body);
  li.append(head, body);

  const imageUrls = getReviewImages(review)
    .map((image) => resolveImageUrl(image.url))
    .filter((url): url is string => url !== null);
  if (imageUrls.length > 0) {
    const wrap = el("div", "review-images");
    for (const imageUrl of imageUrls) {
      const link = document.createElement("a");
      link.className = "review-image-link";
      link.href = imageUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "添付画像を原寸で開く");
      const img = document.createElement("img");
      img.className = "review-image";
      img.src = imageUrl;
      img.alt = "レビューに添付された画像";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      link.append(img);
      wrap.append(link);
    }
    li.append(wrap);
  }

  const reactions = buildReactionRow(
    review.reactions ?? [],
    async (emoji): Promise<ApiReaction[] | null> => {
      try {
        const res = await fetchJson<ApiReactionsResponse>(
          `/v1/reviews/${review.id}/reactions`,
          { method: "POST", body: { emoji } },
        );
        review.reactions = res.reactions;
        return res.reactions;
      } catch (e) {
        if (!session) {
          renderLogin(e instanceof Error ? e.message : String(e), true);
        } else {
          onError(e instanceof Error ? e.message : String(e));
        }
        return null;
      }
    },
  );
  li.append(reactions.element);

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
  app.replaceChildren(el("div", "note", "読み込み中…"), privacyFooter());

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
  await syncSessionUser(user);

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
  const nameEl = el("div", "profile-name", user.displayName);
  head.append(nameEl);

  const stats = el("div", "stats");
  stats.append(
    el("span", "", `レビュー ${me.stats.reviewCount}件 / 平均 `),
    buildStars(me.stats.averageRating, 14),
    el("span", "", ` ${me.stats.averageRating?.toFixed(1) ?? "-"}`),
  );

  const status = el("div", "status error");
  const list = el("ol", "review-list") as HTMLOListElement;
  if (reviews.reviews.length === 0) {
    list.append(el("li", "review-item", "レビューはありません"));
  } else {
    list.replaceChildren(
      ...reviews.reviews.map((review) =>
        renderReviewItem(review, (message) => {
          status.textContent = message;
        }),
      ),
    );
  }

  const moreWrap = el("div", "more-wrap");
  if (page < totalPages) {
    const more = btn("button button-sub", "もっと見る");
    more.addEventListener("click", () => {
      page += 1;
      void renderProfile();
    });
    moreWrap.append(more);
  }

  const logoutBtn = btn("button button-block button-sub logout-button", "ログアウト");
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
    buildDisplayNameEditor(user, nameEl),
    el("div", "section-title", "自分のレビュー"),
    status,
    list,
    moreWrap,
    logoutBtn,
    privacyFooter(),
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
