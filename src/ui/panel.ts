import type {
  ApiReaction,
  ApiReview,
  ApiReviewImage,
  ApiUser,
  ReviewSort,
} from "../shared/types";
import { PRIVACY_POLICY_URL } from "../shared/config";
import { getCurrentUser } from "../core/auth";
import { IMAGE_ACCEPT_ATTR, prepareImageFile, type PreparedImage } from "../core/image";
import {
  MAX_REVIEW_IMAGES,
  buildKeepImageIds,
  editImageCount,
  getReviewImages,
  imageLimitError,
  isValidReviewBody,
  resolveImageUrl,
  shouldShowPostForm,
  splitMyReview,
  startInlineEdit,
  toggleRemovedImage,
  validateDisplayNameInput,
  type InlineEditDraft,
} from "../core/review";
import { api, authLogin, authLogout, type MutationResult } from "./api";
import { buildReactionRow } from "./reactions";
import { buildStars } from "./stars";

/**
 * BOOTH ページに差し込むレビューパネル。
 * - Shadow DOM で BOOTH 側 CSS との干渉を隔離する
 * - レビュー本文は textContent で表示し、HTML として解釈しない (XSS対策)
 * - 投稿・編集・削除・通報・リアクションは Discord ログイン必須。未ログインは閲覧のみ
 * - 自分のレビューは一覧の先頭に固定し、その場でインライン編集できる。
 *   投稿フォームは未投稿のときだけ出す
 * - ヘッダーのユーザー表示からプロフィール画面 (パネル内ビュー) へ遷移する
 * - 添付画像は最大3枚。上限超過時に自動圧縮してから multipart で送る
 */

export type PanelHandle = { destroy(): void };

type CreateEl<T extends HTMLElement = HTMLElement> = {
  (tag: string, cls?: string, text?: string): T;
};

type MountDeps = {
  shadowRoot: ShadowRoot;
  itemId: number;
  /** ショップページモード。itemId は無視され、ショップ集計 API を使う */
  mode?: "item" | "shop";
  /** ショップモードでの対象ショップ (BOOTH のサブドメイン) */
  shop?: string | null;
  /** 投稿時に現在URLのショップ紐付けを付けるためのコールバック */
  getShop?: () => string | null;
};

const SORT_OPTIONS: { value: ReviewSort; label: string }[] = [
  { value: "newest", label: "新しい順" },
  { value: "rating_desc", label: "評価が高い順" },
  { value: "rating_asc", label: "評価が低い順" },
];

export function mountPanel(deps: MountDeps): PanelHandle {
  const { shadowRoot, itemId, mode = "item", shop = null, getShop } = deps;
  const isShop = mode === "shop" && shop !== null;

  let page = 1;
  let totalPages = 1;
  let sort: ReviewSort = "newest";
  let currentReviews: ApiReview[] = [];
  let mine: ApiReview | null = null;
  /** 一覧 (myReview 含む) を一度でも取得したか。取得前は投稿フォームを出さない */
  let reviewsLoaded = false;
  /** ログイン中ユーザー (未ログイン・期限切れは null) */
  let currentUser: ApiUser | null = null;
  let authLoaded = false;
  let view: "reviews" | "profile" = "reviews";
  let profilePage = 1;
  let profileTotalPages = 1;
  let destroyed = false;
  // 投稿フォームの状態
  let selectedRating = 0;
  /** 入力中の本文。再描画 (画像圧縮完了・再取得等) で消えないよう保持する */
  let draftBody: string | null = null;
  // インライン編集の状態 (null なら編集していない)
  let editDraft: InlineEditDraft | null = null;

  /** 選択済み画像1件 (圧縮済みファイル + プレビューURL) */
  type PreparedEntry = { key: number; prepared: PreparedImage; previewUrl: string };
  type ImageState = {
    entries: PreparedEntry[];
    error: string | null;
    processing: boolean;
    seq: number;
  };
  const newImageState = (): ImageState => ({
    entries: [],
    error: null,
    processing: false,
    seq: 0,
  });
  const postImages = newImageState();
  const editImages = newImageState();
  let imageEntrySeq = 0;

  const el: CreateEl = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node as HTMLElement;
  };

  /** type="button" 付きの <button> を作るヘルパー */
  const btn = (cls: string, text: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.className = cls;
    b.textContent = text;
    b.type = "button";
    return b;
  };

  function avatarImg(url: string | null, size: number, alt: string): HTMLImageElement | null {
    if (!url) return null;
    const img = document.createElement("img");
    img.className = "br-avatar";
    img.src = url;
    img.alt = alt;
    img.width = size;
    img.height = size;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    return img;
  }

  // ---- skeleton ----
  shadowRoot.innerHTML = "";
  const styleNode = document.createElement("style");
  styleNode.textContent = PANEL_CSS;
  const root = el("div", "br-root");

  const authArea = el("div", "br-auth");
  const mainArea = el("div", "br-main");
  const profileArea = el("div", "br-profile");
  profileArea.hidden = true;
  const toolbar = el("div", "br-toolbar");
  const summaryLine = el("div", "br-summary", "読み込み中…");
  const sortWrap = el("label", "br-sort");
  sortWrap.append(el("span", "br-sort-label", "並び替え"));
  const sortSelect = document.createElement("select");
  sortSelect.className = "br-select";
  sortSelect.setAttribute("aria-label", "レビューの並び替え");
  for (const option of SORT_OPTIONS) {
    const opt = document.createElement("option");
    opt.value = option.value;
    opt.textContent = option.label;
    sortSelect.append(opt);
  }
  sortSelect.value = sort;
  sortSelect.addEventListener("change", () => {
    sort = sortSelect.value as ReviewSort;
    page = 1;
    void refresh();
  });
  sortWrap.append(sortSelect);
  toolbar.append(summaryLine, sortWrap);
  const list = el("ol", "br-list") as HTMLOListElement;
  const moreWrap = el("div", "br-more");
  const formArea = el("div", "br-form");
  const statusArea = el("div", "br-status-area");

  if (isShop) {
    // ショップページでは「どの商品へのレビューか」が文脈としてないため投稿フォームは出さない
    mainArea.append(toolbar, list, moreWrap);
  } else {
    mainArea.append(toolbar, list, moreWrap, formArea);
  }
  const footer = el("div", "br-footer");
  const privacyLink = document.createElement("a");
  privacyLink.className = "br-privacy-link";
  privacyLink.href = PRIVACY_POLICY_URL;
  privacyLink.target = "_blank";
  privacyLink.rel = "noopener noreferrer";
  privacyLink.textContent = "プライバシーポリシー";
  footer.append(privacyLink);
  root.append(authArea, mainArea, profileArea, statusArea, footer);
  shadowRoot.append(styleNode, root);
  renderAuth();
  if (!isShop) renderForm();

  function setStatus(message: string, isError = false): void {
    statusArea.replaceChildren(el("div", isError ? "br-status br-error" : "br-status", message));
  }

  function clearStatus(): void {
    statusArea.replaceChildren();
  }

  function stars(rating: number): string {
    return "★".repeat(rating) + "☆".repeat(5 - rating);
  }

  function formatDate(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? iso
      : d.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  // ---- 認証エリア / ログイン遷移 ----

  function renderAuth(): void {
    authArea.replaceChildren();
    if (!authLoaded) {
      authArea.append(el("span", "br-auth-note", "確認中…"));
      return;
    }
    if (!currentUser) {
      const loginBtn = btn("br-button br-login-btn", "Discordでログイン");
      loginBtn.addEventListener("click", () => void doLogin(loginBtn));
      authArea.append(loginBtn);
      return;
    }
    // ログイン中: アバター＋表示名。クリックでプロフィール画面へ
    const profileBtn = btn("br-user-btn", "");
    const img = avatarImg(currentUser.avatarUrl, 24, currentUser.displayName);
    if (img) profileBtn.append(img);
    profileBtn.append(
      el("span", "br-user-name", currentUser.displayName),
      el("span", "br-user-hint", "プロフィール"),
    );
    profileBtn.setAttribute("aria-label", "プロフィール画面を開く");
    profileBtn.addEventListener("click", () => void showProfile());
    authArea.append(profileBtn);
  }

  async function doLogin(button?: HTMLButtonElement): Promise<boolean> {
    clearStatus();
    if (button) button.disabled = true;
    try {
      const res = await authLogin();
      if (!res.ok) {
        setStatus(res.message, true);
        return false;
      }
      currentUser = res.user;
      authLoaded = true;
      renderAuth();
      setStatus("ログインしました");
      await refresh({ resetPage: true });
      return true;
    } catch (e) {
      setStatus(asMessage(e), true);
      return false;
    } finally {
      if (button) button.disabled = false;
    }
  }

  /** 未ログイン時に操作しようとしたらログインを促す */
  async function promptLogin(action: string): Promise<boolean> {
    if (currentUser) return true;
    if (!confirm(`${action}にはログインが必要です。ログインしますか?`)) {
      setStatus(`${action}にはログインが必要です`, true);
      return false;
    }
    return doLogin();
  }

  /** 401 を受けたら未ログイン状態に戻す */
  function handleUnauthorized(): void {
    currentUser = null;
    mine = null;
    cancelInlineEdit();
    renderAuth();
    renderList();
    if (!isShop) renderForm();
    setStatus("ログインの有効期限が切れました。再度ログインしてください。", true);
  }

  async function loadAuth(): Promise<void> {
    try {
      currentUser = await getCurrentUser();
    } catch {
      currentUser = null;
    }
    authLoaded = true;
    renderAuth();
    if (!isShop) renderForm();
  }

  // ---- プロフィール画面 ----

  function showReviews(): void {
    view = "reviews";
    profileArea.hidden = true;
    mainArea.hidden = false;
  }

  async function showProfile(): Promise<void> {
    if (!currentUser) return;
    view = "profile";
    profilePage = 1;
    mainArea.hidden = true;
    profileArea.hidden = false;
    profileArea.replaceChildren(el("div", "br-profile-loading", "読み込み中…"));
    await renderProfile();
  }

  /** 表示名の編集欄 (プロフィール画面) */
  function buildDisplayNameEditor(user: ApiUser, nameEl: HTMLElement): HTMLElement {
    const wrap = el("div", "br-name-editor");
    const label = el("div", "br-field-label", "表示名");
    const row = el("div", "br-name-row");
    const input = document.createElement("input");
    input.className = "br-input";
    input.type = "text";
    input.value = user.customDisplayName ?? "";
    input.placeholder = user.customDisplayName ? "" : user.displayName;
    input.setAttribute("aria-label", "表示名");
    const saveBtn = btn("br-button", "保存する");
    row.append(input, saveBtn);
    const help = el("div", "br-field-help", "32文字まで");
    const status = el("div", "br-field-status");
    wrap.append(label, row, help, status);

    const save = async (): Promise<void> => {
      const validation = validateDisplayNameInput(input.value);
      if (!validation.ok) {
        status.className = "br-field-status br-error";
        status.textContent = validation.message;
        return;
      }
      saveBtn.disabled = true;
      input.disabled = true;
      status.className = "br-field-status";
      status.textContent = "保存しています…";
      try {
        const res = await api.updateDisplayName(validation.value);
        if (!res.ok) {
          if (res.status === 401) {
            showReviews();
            handleUnauthorized();
            return;
          }
          status.className = "br-field-status br-error";
          status.textContent = errorMessage(res);
          return;
        }
        const updated = res.data.user;
        currentUser = updated;
        renderAuth();
        nameEl.textContent = updated.displayName;
        input.value = updated.customDisplayName ?? "";
        input.placeholder = updated.customDisplayName ? "" : updated.displayName;
        status.textContent = "表示名を保存しました";
        // 一覧・自分のレビューに出ている自分の名前も即時更新する
        profileArea
          .querySelectorAll(".br-author-name")
          .forEach((node) => (node.textContent = updated.displayName));
        if (mine?.author) {
          mine.author = { ...mine.author, displayName: updated.displayName };
          renderList();
        }
      } catch (e) {
        status.className = "br-field-status br-error";
        status.textContent = asMessage(e);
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

  async function renderProfile(): Promise<void> {
    if (view !== "profile" || !currentUser) return;
    const [meRes, reviewsRes] = await Promise.all([api.me(), api.myReviews(profilePage)]);
    if (destroyed || view !== "profile") return;
    if (!meRes.ok) {
      if (meRes.status === 401) {
        showReviews();
        handleUnauthorized();
        return;
      }
      profileArea.replaceChildren(el("div", "br-status br-error", errorMessage(meRes)));
      return;
    }
    const { user, stats } = meRes.data;
    currentUser = user;
    renderAuth();

    const backBtn = btn("br-link", "← レビュー一覧に戻る");
    backBtn.addEventListener("click", showReviews);

    const head = el("div", "br-profile-head");
    const img = avatarImg(user.avatarUrl, 48, user.displayName);
    if (img) head.append(img);
    const nameEl = el("div", "br-profile-name", user.displayName);
    head.append(nameEl);

    const statsLine = el("div", "br-profile-stats");
    statsLine.append(
      el("span", "", `レビュー ${stats.reviewCount}件 / 平均 `),
      buildStars(stats.averageRating, 14),
      el("span", "", ` ${stats.averageRating?.toFixed(1) ?? "-"}`),
    );

    const logoutBtn = btn("br-button br-button-sub", "ログアウト");
    logoutBtn.addEventListener("click", async () => {
      logoutBtn.disabled = true;
      await authLogout();
      currentUser = null;
      mine = null;
      cancelInlineEdit();
      showReviews();
      renderAuth();
      renderList();
      if (!isShop) renderForm();
      setStatus("ログアウトしました");
      await refresh({ resetPage: true });
    });

    const myList = el("ol", "br-list") as HTMLOListElement;
    if (reviewsRes.ok) {
      profileTotalPages = Math.max(1, reviewsRes.data.totalPages);
      myList.replaceChildren(
        ...reviewsRes.data.reviews.map((review) => renderReviewItem(review, { own: true })),
      );
      if (reviewsRes.data.reviews.length === 0) {
        myList.append(el("li", "br-item", "レビューはありません"));
      }
    } else {
      myList.append(el("li", "br-item br-error", errorMessage(reviewsRes)));
    }

    const moreWrapProfile = el("div", "br-more");
    if (profilePage < profileTotalPages) {
      const more = btn("br-button br-button-sub", "もっと見る");
      more.addEventListener("click", () => {
        profilePage += 1;
        void renderProfile();
      });
      moreWrapProfile.append(more);
    }

    profileArea.replaceChildren(
      backBtn,
      head,
      statsLine,
      buildDisplayNameEditor(user, nameEl),
      el("div", "br-profile-title", "自分のレビュー"),
      myList,
      moreWrapProfile,
      logoutBtn,
    );
  }

  // ---- list / summary ----

  /** 通報ボタンを作る共通ヘルパー */
  function createReportButton(review: ApiReview): HTMLButtonElement {
    const reportBtn = btn("br-link", "通報");
    reportBtn.addEventListener("click", async () => {
      if (!(await promptLogin("通報"))) return;
      if (!confirm("このレビューを通報しますか?")) return;
      clearStatus();
      try {
        const res = await api.report(review.id);
        handleMutation(res, "通報を受け付けました");
      } catch (e) {
        setStatus(asMessage(e), true);
      }
    });
    return reportBtn;
  }

  /** リアクションのトグル。未ログインなら通報時と同じくログインへ誘導する */
  async function toggleReaction(
    review: ApiReview,
    emoji: string,
  ): Promise<ApiReaction[] | null> {
    const wasLoggedIn = currentUser !== null;
    if (!(await promptLogin("リアクション"))) return null;
    clearStatus();
    try {
      const res = await api.react(review.id, emoji);
      if (!res.ok) {
        if (res.status === 401) {
          handleUnauthorized();
        } else {
          setStatus(errorMessage(res), true);
        }
        return null;
      }
      review.reactions = res.data.reactions;
      if (!wasLoggedIn) {
        // ログイン直後は一覧が再描画済みのため、reacted 表示を合わせ直す
        await refresh();
      }
      return res.data.reactions;
    } catch (e) {
      setStatus(asMessage(e), true);
      return null;
    }
  }

  function renderAuthor(review: ApiReview): HTMLElement {
    const wrap = el("span", "br-author");
    const author = review.author;
    if (!author) return wrap;
    const img = avatarImg(author.avatarUrl, 20, author.displayName);
    if (img) wrap.append(img);
    wrap.append(el("span", "br-author-name", author.displayName));
    return wrap;
  }

  /** 添付画像のサムネイル横並び。クリックで新規タブに原寸表示 */
  function renderReviewImages(review: ApiReview): HTMLElement | null {
    const images = getReviewImages(review)
      .map((image) => resolveImageUrl(image.url))
      .filter((url): url is string => url !== null);
    if (images.length === 0) return null;
    const wrap = el("div", "br-review-images");
    for (const url of images) {
      const link = document.createElement("a");
      link.className = "br-review-image-link";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", "添付画像を原寸で開く");
      const img = document.createElement("img");
      img.className = "br-review-image";
      img.src = url;
      img.alt = "レビューに添付された画像";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      link.append(img);
      wrap.append(link);
    }
    return wrap;
  }

  function renderReviewItem(
    review: ApiReview,
    opts: { own?: boolean; pinned?: boolean } = {},
  ): HTMLLIElement {
    const li = el("li", opts.pinned ? "br-item br-item-mine" : "br-item") as HTMLLIElement;
    const head = el("div", "br-item-head");
    head.append(el("span", "br-stars", stars(review.rating)));
    head.append(renderAuthor(review));
    head.append(el("time", "br-date", formatDate(review.createdAt)));
    if (opts.pinned) {
      head.append(el("span", "br-mine-badge", "あなたのレビュー"));
    }
    const reactions = buildReactionRow(review.reactions ?? [], (emoji) =>
      toggleReaction(review, emoji),
    );
    const foot = el("div", "br-item-foot");

    if (review.itemId !== undefined && (isShop || opts.own) && !opts.pinned) {
      // ショップ一覧・プロフィールの自分のレビューでは元商品へのリンクを付ける
      const link = document.createElement("a");
      link.className = "br-item-link";
      link.href =
        isShop && shop
          ? `https://${shop}.booth.pm/items/${review.itemId}`
          : `https://booth.pm/ja/items/${review.itemId}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "商品ページへ ↗";
      foot.append(link);
    }

    const isEditing = opts.pinned === true && editDraft !== null;
    if (opts.pinned && !isEditing) {
      const editBtn = btn("br-link", "編集");
      editBtn.addEventListener("click", () => startInlineEditFor(review));
      const deleteBtn = btn("br-link", "削除");
      deleteBtn.addEventListener("click", () => void deleteMine(review, deleteBtn));
      foot.append(editBtn, deleteBtn);
    } else if (!opts.own) {
      foot.append(createReportButton(review));
    }

    li.append(head);
    if (isEditing && editDraft) {
      // その場で編集フォームに切り替える (別フォームへの遷移・スクロールはしない)
      li.append(buildInlineEditor(review, editDraft));
    } else {
      // 本文は textContent のみ (innerHTML は使わない)
      li.append(el("div", "br-body", review.body));
      const images = renderReviewImages(review);
      if (images) li.append(images);
    }
    li.append(reactions.element, foot);
    return li;
  }

  function renderList(): void {
    const items: HTMLLIElement[] = [];
    // 自分のレビューはソート・ページングに影響されず先頭に固定する
    if (!isShop && mine) {
      items.push(renderReviewItem(mine, { own: true, pinned: true }));
    }
    for (const review of currentReviews) {
      if (mine && review.id === mine.id) continue;
      items.push(renderReviewItem(review));
    }
    list.replaceChildren(...items);
  }

  async function deleteMine(review: ApiReview, button: HTMLButtonElement): Promise<void> {
    if (!confirm("レビューを削除しますか?")) return;
    button.disabled = true;
    clearStatus();
    try {
      const res = await api.remove(review.id);
      if (res.ok) {
        mine = null;
        cancelInlineEdit();
        renderList();
        renderForm();
      }
      handleMutation(res, "レビューを削除しました");
    } catch (e) {
      button.disabled = false;
      setStatus(asMessage(e), true);
    }
  }

  function handleMutation(res: MutationResult, successMessage: string): void {
    if (!res.ok) {
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      setStatus(errorMessage(res), true);
      return;
    }
    setStatus(successMessage);
    void refresh({ resetPage: true });
  }

  async function refresh(opts?: { resetPage?: boolean }): Promise<void> {
    if (destroyed) return;
    if (opts?.resetPage) page = 1;

    const [summaryRes, listRes] = await Promise.all([
      isShop ? api.shopSummary(shop as string) : api.summary(itemId),
      isShop ? api.shopList(shop as string, page, sort) : api.list(itemId, page, sort),
    ]);
    if (destroyed) return;

    if (!listRes.ok) {
      setStatus(errorMessage(listRes), true);
      return;
    }
    totalPages = Math.max(1, listRes.data.totalPages);
    reviewsLoaded = true;
    if (!isShop) {
      // 自分のレビューは一覧レスポンスの myReview で受け取る
      // (reviews / total からは除外済みで、どのページでも返る)
      const split = splitMyReview(listRes.data);
      mine = split.mine;
      currentReviews = split.reviews;
      if (!mine && editDraft) cancelInlineEdit();
      renderForm();
    } else {
      currentReviews = listRes.data.reviews;
    }
    renderList();

    if (!summaryRes.ok) {
      summaryLine.textContent = errorMessage(summaryRes);
    } else {
      const { count, average } = summaryRes.data;
      if (count === 0) {
        summaryLine.replaceChildren(buildStars(null, 16), el("span", "", " 0件"));
      } else {
        summaryLine.replaceChildren(
          buildStars(average, 16),
          el("span", "", ` ${average?.toFixed(1) ?? "-"} (${count}件)`),
        );
      }
    }

    moreWrap.replaceChildren();
    if (page < totalPages) {
      const more = btn("br-button br-button-sub", "もっと見る");
      more.addEventListener("click", () => {
        page += 1;
        void refresh();
      });
      moreWrap.append(more);
    }
  }

  function errorMessage(res: { message: string; code?: string; status: number }): string {
    if (res.status === 401) {
      return "ログインが必要です。Discordでログインしてください。";
    }
    if (res.status === 429) {
      return "リクエストが集中しています。しばらく待ってから再試行してください。";
    }
    if (res.status === 0) {
      return `APIに接続できません (${res.message})`;
    }
    return res.message;
  }

  function asMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }

  // ---- post / inline edit form ----

  type ImageContext = "post" | "edit";

  function imageStateOf(context: ImageContext): ImageState {
    return context === "post" ? postImages : editImages;
  }

  function rerenderImageContext(context: ImageContext): void {
    if (context === "post") {
      renderForm();
    } else {
      renderList();
    }
  }

  function clearImageState(state: ImageState): void {
    state.seq += 1;
    for (const entry of state.entries) URL.revokeObjectURL(entry.previewUrl);
    state.entries = [];
    state.error = null;
    state.processing = false;
  }

  /** 現在の画像枚数 (編集時は既存の保持分を含む) */
  function currentImageCount(context: ImageContext): number {
    const state = imageStateOf(context);
    if (context === "edit" && mine && editDraft) {
      return editImageCount(mine, editDraft, state.entries.length);
    }
    return state.entries.length;
  }

  async function handleImageFiles(context: ImageContext, files: File[]): Promise<void> {
    if (files.length === 0) return;
    const state = imageStateOf(context);
    const limitError = imageLimitError(currentImageCount(context), files.length);
    if (limitError) {
      // 上限を超える選択は受け付けない
      state.error = limitError;
      rerenderImageContext(context);
      return;
    }
    const seq = ++state.seq;
    state.processing = true;
    state.error = null;
    rerenderImageContext(context);
    try {
      for (const file of files) {
        try {
          // 上限超過・長辺過大の画像はここで自動圧縮される
          const prepared = await prepareImageFile(file);
          if (seq !== state.seq || destroyed) return;
          state.entries.push({
            key: ++imageEntrySeq,
            prepared,
            previewUrl: URL.createObjectURL(prepared.file),
          });
        } catch (e) {
          if (seq !== state.seq || destroyed) return;
          state.error = asMessage(e);
        }
      }
    } finally {
      if (seq === state.seq && !destroyed) {
        state.processing = false;
        rerenderImageContext(context);
      }
    }
  }

  /** 画像添付エリア (複数選択・プレビュー・個別削除。編集時は既存画像も並べる) */
  function buildImageField(context: ImageContext): HTMLElement {
    const state = imageStateOf(context);
    const wrap = el("div", "br-image-field");
    wrap.append(el("div", "br-field-label", `画像（${MAX_REVIEW_IMAGES}枚まで）`));

    const input = document.createElement("input");
    input.className = "br-file-input";
    input.type = "file";
    input.accept = IMAGE_ACCEPT_ATTR;
    input.multiple = true;
    input.disabled = state.processing;
    input.setAttribute("aria-label", "画像を選ぶ");
    input.addEventListener("change", () => {
      const files = input.files ? Array.from(input.files) : [];
      void handleImageFiles(context, files);
    });
    wrap.append(input);

    if (state.processing) {
      wrap.append(el("div", "br-field-status", "圧縮中…"));
    }
    if (state.error) {
      const row = el("div", "br-image-error-row");
      const error = el("span", "br-field-status br-error", state.error);
      error.setAttribute("role", "alert");
      const dismissBtn = btn("br-link", "×");
      dismissBtn.setAttribute("aria-label", "エラーを閉じる");
      dismissBtn.addEventListener("click", () => {
        state.error = null;
        rerenderImageContext(context);
      });
      row.append(error, dismissBtn);
      wrap.append(row);
    }

    const previews = el("div", "br-image-previews");

    // 編集時: 既存画像。×で削除予定にし、もう一度押すと戻る
    if (context === "edit" && mine && editDraft) {
      const draft = editDraft;
      for (const image of getReviewImages(mine)) {
        const url = resolveImageUrl(image.url);
        if (!url) continue;
        const removed = image.id !== null && draft.removedImageIds.has(image.id);
        const item = el(
          "div",
          removed ? "br-image-preview-item br-image-removed" : "br-image-preview-item",
        );
        const img = document.createElement("img");
        img.className = "br-image-preview";
        img.src = url;
        img.alt = "添付済みの画像";
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        item.append(img);
        if (image.id !== null) {
          const imageId = image.id;
          const toggleBtn = btn("br-image-remove", removed ? "戻す" : "×");
          toggleBtn.setAttribute(
            "aria-label",
            removed ? "画像の削除を取り消す" : "この画像を削除する",
          );
          toggleBtn.addEventListener("click", () => {
            if (!editDraft) return;
            if (removed) {
              // 新規追加後に戻すと上限を超える場合は受け付けない
              const limitError = imageLimitError(currentImageCount("edit"), 1);
              if (limitError) {
                state.error = limitError;
                renderList();
                return;
              }
            }
            editDraft = toggleRemovedImage(editDraft, imageId);
            state.error = null;
            renderList();
          });
          item.append(toggleBtn);
        }
        previews.append(item);
      }
    }

    // 新規選択分
    for (const entry of state.entries) {
      const item = el("div", "br-image-preview-item");
      const img = document.createElement("img");
      img.className = "br-image-preview";
      img.src = entry.previewUrl;
      img.alt = "添付する画像のプレビュー";
      item.append(img);
      if (entry.prepared.compressed) {
        item.append(el("span", "br-image-note", "圧縮済み"));
      }
      const removeBtn = btn("br-image-remove", "×");
      removeBtn.setAttribute("aria-label", "この画像を外す");
      removeBtn.addEventListener("click", () => {
        URL.revokeObjectURL(entry.previewUrl);
        state.entries = state.entries.filter((e) => e.key !== entry.key);
        state.error = null;
        rerenderImageContext(context);
      });
      item.append(removeBtn);
      previews.append(item);
    }

    if (previews.childElementCount > 0) wrap.append(previews);
    return wrap;
  }

  /** 星の選択UI (投稿・編集で共用) */
  function buildStarInput(
    rating: number,
    onSelect: (rating: number) => void,
  ): { element: HTMLElement; paint: (rating: number) => void } {
    const wrap = el("span", "br-star-wrap");
    const starsRow = el("span", "br-star-input");
    const ratingLabel = el("span", "br-rating-label", rating === 0 ? "評価" : `${rating}/5`);
    const paint = (value: number): void => {
      starsRow
        .querySelectorAll<HTMLButtonElement>(".br-star")
        .forEach((b, i) => b.classList.toggle("br-star-on", i < value));
      ratingLabel.textContent = value === 0 ? "評価" : `${value}/5`;
    };
    for (let r = 1; r <= 5; r++) {
      const starBtn = btn("br-star", "★");
      starBtn.setAttribute("aria-label", `${r}つ星で評価`);
      starBtn.addEventListener("click", () => {
        paint(r);
        onSelect(r);
      });
      starsRow.append(starBtn);
    }
    wrap.append(starsRow, ratingLabel);
    paint(rating);
    return { element: wrap, paint };
  }

  /** 本文テキストボックス + 文字数 (投稿・編集で共用) */
  function buildBodyInput(
    initial: string,
    onInput: (value: string) => void,
  ): { element: HTMLElement; textarea: HTMLTextAreaElement } {
    const wrap = el("div", "br-body-input");
    const textarea = el("textarea", "br-textarea") as HTMLTextAreaElement;
    textarea.value = initial;
    textarea.rows = 4;
    textarea.maxLength = 2000;
    textarea.placeholder = "レビュー本文";
    textarea.setAttribute("aria-label", "レビュー本文");
    const counter = el("div", "br-counter", `${initial.length} / 2000`);
    textarea.addEventListener("input", () => {
      counter.textContent = `${textarea.value.length} / 2000`;
      onInput(textarea.value);
    });
    wrap.append(textarea, counter);
    return { element: wrap, textarea };
  }

  // ---- インライン編集 ----

  function startInlineEditFor(review: ApiReview): void {
    editDraft = startInlineEdit(review);
    clearImageState(editImages);
    renderList();
  }

  function cancelInlineEdit(): void {
    editDraft = null;
    clearImageState(editImages);
  }

  function buildInlineEditor(review: ApiReview, draft: InlineEditDraft): HTMLElement {
    const wrap = el("div", "br-inline-editor");
    const saveBtn = btn("br-button br-submit", "保存");
    const cancelBtn = btn("br-link", "キャンセル");

    const updateSaveState = (): void => {
      saveBtn.disabled = !(
        editDraft !== null &&
        editDraft.rating >= 1 &&
        isValidReviewBody(editDraft.body) &&
        currentImageCount("edit") <= MAX_REVIEW_IMAGES &&
        !editImages.processing &&
        !editImages.error
      );
    };

    const starInput = buildStarInput(draft.rating, (rating) => {
      if (editDraft) editDraft = { ...editDraft, rating };
      updateSaveState();
    });
    const bodyInput = buildBodyInput(draft.body, (value) => {
      if (editDraft) editDraft = { ...editDraft, body: value };
      updateSaveState();
    });

    cancelBtn.addEventListener("click", () => {
      cancelInlineEdit();
      renderList();
    });

    saveBtn.addEventListener("click", async () => {
      if (!mine || !editDraft) return;
      if (editDraft.rating < 1 || !isValidReviewBody(editDraft.body)) return;
      if (editImages.processing || editImages.error) return;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      clearStatus();
      try {
        const existing: ApiReviewImage[] = Array.isArray(mine.images) ? mine.images : [];
        const res = await api.patch(review.id, {
          rating: editDraft.rating,
          body: editDraft.body,
          keepImageIds: buildKeepImageIds(existing, editDraft.removedImageIds),
          images: editImages.entries.map((entry) => entry.prepared.file),
        });
        if (res.ok) {
          cancelInlineEdit();
          renderList();
        } else {
          saveBtn.disabled = false;
          cancelBtn.disabled = false;
        }
        handleMutation(res, "レビューを更新しました");
      } catch (e) {
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        setStatus(asMessage(e), true);
      }
    });

    const actions = el("div", "br-actions");
    actions.append(saveBtn, cancelBtn);
    wrap.append(starInput.element, bodyInput.element, buildImageField("edit"), actions);
    updateSaveState();
    return wrap;
  }

  /** 投稿フォーム。ログイン中かつ未投稿のときだけ出す */
  function renderForm(): void {
    formArea.replaceChildren();

    if (
      !authLoaded ||
      !reviewsLoaded ||
      !shouldShowPostForm({ loggedIn: currentUser !== null, mine, isShop })
    ) {
      return;
    }

    const title = el("div", "br-form-title", "レビューを投稿");
    const submit = btn("br-button br-submit", "投稿する");

    const updateSubmitState = (): void => {
      submit.disabled = !(
        selectedRating >= 1 &&
        isValidReviewBody(draftBody ?? "") &&
        !postImages.processing &&
        !postImages.error
      );
    };

    const starInput = buildStarInput(selectedRating, (rating) => {
      selectedRating = rating;
      updateSubmitState();
    });
    const bodyInput = buildBodyInput(draftBody ?? "", (value) => {
      draftBody = value;
      updateSubmitState();
    });

    submit.addEventListener("click", async () => {
      const body = draftBody ?? "";
      if (selectedRating < 1 || !isValidReviewBody(body)) return;
      if (postImages.processing || postImages.error) return;
      submit.disabled = true;
      clearStatus();
      try {
        const res = await api.post(itemId, {
          rating: selectedRating,
          body,
          shop: getShop?.() ?? null,
          images: postImages.entries.map((entry) => entry.prepared.file),
        });
        if (res.ok) {
          selectedRating = 0;
          draftBody = null;
          clearImageState(postImages);
          // 投稿済みになるのでフォームは消え、自分のレビューが先頭に固定される
          formArea.replaceChildren();
        } else {
          submit.disabled = false;
        }
        handleMutation(res, "レビューを投稿しました");
      } catch (e) {
        submit.disabled = false;
        setStatus(asMessage(e), true);
      }
    });

    const actions = el("div", "br-actions");
    actions.append(submit);
    formArea.append(
      title,
      starInput.element,
      bodyInput.element,
      buildImageField("post"),
      actions,
    );
    updateSubmitState();
  }

  void (async () => {
    await loadAuth();
    await refresh({ resetPage: true });
  })();

  return {
    destroy(): void {
      destroyed = true;
      clearImageState(postImages);
      clearImageState(editImages);
      if (shadowRoot.host.isConnected && shadowRoot.host.id === "boothreview-panel-host") {
        shadowRoot.host.remove();
      }
    },
  };
}

const PANEL_CSS = `
  .br-root {
    all: initial;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.5;
    color: #222;
    background: #fafafa;
    border: 1px solid #e0e0e0;
    border-radius: 8px;
    padding: 12px;
    margin: 8px 0;
    display: block;
    box-sizing: border-box;
  }
  .br-root *, .br-root *::before, .br-root *::after { box-sizing: border-box; }
  .br-auth {
    display: flex;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    border-bottom: 1px solid #eee;
    padding-bottom: 8px;
    margin-bottom: 8px;
  }
  .br-auth-note { color: #555; font-size: 13px; }
  .br-button {
    background: #0074c8;
    color: #fff;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 6px 14px;
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    line-height: 1.4;
    white-space: nowrap;
  }
  .br-button:disabled { opacity: .45; cursor: default; }
  .br-button-sub { background: #eee; color: #333; border-color: #ddd; }
  .br-login-btn { background: #5865f2; }
  .br-user-btn {
    display: inline-flex;
    gap: 8px;
    align-items: center;
    background: none;
    border: none;
    cursor: pointer;
    font: inherit;
    color: #222;
    padding: 2px 4px;
    border-radius: 6px;
  }
  .br-user-btn:hover { background: #f0f0f0; }
  .br-avatar { border-radius: 50%; object-fit: cover; vertical-align: middle; flex: none; }
  .br-user-name { font-weight: 600; }
  .br-user-hint { color: #0074c8; font-size: 12px; }
  .br-toolbar {
    display: flex;
    gap: 12px;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    margin-bottom: 8px;
  }
  .br-summary { font-weight: 600; }
  .br-sort { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; color: #555; }
  .br-select, .br-input {
    font: inherit;
    font-size: 13px;
    color: #222;
    background: #fff;
    border: 1px solid #ccc;
    border-radius: 6px;
    padding: 5px 8px;
  }
  .br-list { list-style: none; margin: 0; padding: 0; }
  .br-item { border-top: 1px solid #eee; padding: 10px 0; }
  .br-item:first-child { border-top: none; }
  .br-item-mine {
    background: #f0f6fb;
    border: 1px solid #d7e9f5;
    border-radius: 6px;
    padding: 10px;
    margin-bottom: 4px;
  }
  .br-mine-badge {
    color: #005a9e;
    background: #e8f3fb;
    border-radius: 999px;
    padding: 1px 8px;
    font-size: 12px;
    font-weight: 600;
  }
  .br-inline-editor { margin-top: 6px; }
  .br-item-head { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .br-stars { color: #e8a013; letter-spacing: 2px; font-weight: 600; white-space: nowrap; }
  .br-date { color: #777; font-size: 12px; }
  .br-author { display: inline-flex; gap: 6px; align-items: center; min-width: 0; }
  .br-author-name { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
  .br-body { white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0; }
  .br-review-images { display: flex; gap: 8px; flex-wrap: wrap; margin: 4px 0; }
  .br-review-image-link { display: inline-block; }
  .br-review-image {
    display: block;
    width: 160px;
    max-width: 100%;
    height: 120px;
    object-fit: cover;
    border: 1px solid #e0e0e0;
    border-radius: 6px;
    background: #fff;
  }
  .br-reactions {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    margin-top: 6px;
  }
  .br-reaction-chip, .br-reaction-add, .br-reaction-option {
    font: inherit;
    font-size: 13px;
    line-height: 1.4;
    color: #333;
    background: #fff;
    border: 1px solid #ddd;
    border-radius: 999px;
    padding: 2px 10px;
    cursor: pointer;
  }
  .br-reaction-add { padding: 2px 9px; color: #555; }
  .br-reaction-chip:hover, .br-reaction-add:hover, .br-reaction-option:hover { background: #f0f0f0; }
  .br-reaction-chip-on {
    background: #e8f3fb;
    border-color: #0074c8;
    color: #005a9e;
    font-weight: 600;
  }
  .br-reaction-chip-on:hover { background: #d9ecfa; }
  .br-reaction-chip:disabled, .br-reaction-add:disabled, .br-reaction-option:disabled {
    opacity: .5;
    cursor: default;
  }
  .br-reaction-picker {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    flex-wrap: wrap;
    background: #fff;
    border: 1px solid #ddd;
    border-radius: 999px;
    padding: 3px 6px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, .08);
  }
  .br-reaction-option { border-color: transparent; padding: 2px 7px; font-size: 15px; }
  .br-reaction-option.br-reaction-chip-on { border-color: #0074c8; }
  .br-item-foot { display: flex; justify-content: flex-end; gap: 12px; align-items: center; }
  .br-form:empty { display: none; }
  .br-form { margin-top: 10px; border-top: 1px solid #eee; padding-top: 10px; }
  .br-form-title { font-weight: 600; margin-bottom: 6px; }
  .br-star-wrap { display: inline-flex; align-items: center; }
  .br-star-input { display: inline-flex; gap: 2px; vertical-align: middle; }
  .br-star { font-size: 20px; cursor: pointer; color: #bbb; background: none; border: none; padding: 0 2px; line-height: 1; }
  .br-star-on { color: #e8a013; }
  .br-rating-label { margin-left: 8px; font-size: 12px; color: #555; }
  .br-textarea {
    width: 100%;
    margin-top: 6px;
    padding: 6px 8px;
    border: 1px solid #ccc;
    border-radius: 6px;
    font: inherit;
    resize: vertical;
    background: #fff;
    color: #222;
  }
  .br-counter { color: #888; font-size: 12px; text-align: right; }
  .br-field-label { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
  .br-field-help { color: #777; font-size: 12px; margin-top: 4px; }
  .br-field-status { color: #555; font-size: 13px; margin-top: 6px; min-height: 1em; }
  .br-field-status:empty { margin-top: 0; min-height: 0; }
  .br-image-field {
    margin-top: 8px;
    padding: 10px;
    background: #f5f5f5;
    border: 1px solid #e8e8e8;
    border-radius: 6px;
  }
  .br-file-input { font: inherit; font-size: 13px; max-width: 100%; }
  .br-image-error-row { display: flex; gap: 4px; align-items: center; }
  .br-image-previews { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
  .br-image-preview-item { position: relative; }
  .br-image-preview {
    display: block;
    width: 120px;
    max-width: 100%;
    height: 90px;
    object-fit: cover;
    border: 1px solid #ddd;
    border-radius: 6px;
    background: #fff;
  }
  .br-image-removed .br-image-preview { opacity: .35; }
  .br-image-remove {
    position: absolute;
    top: 4px;
    right: 4px;
    background: rgba(255, 255, 255, .92);
    border: 1px solid #ddd;
    border-radius: 999px;
    color: #333;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    line-height: 1.4;
    padding: 0 7px;
  }
  .br-image-note {
    position: absolute;
    left: 4px;
    bottom: 4px;
    background: rgba(255, 255, 255, .92);
    border-radius: 4px;
    color: #555;
    font-size: 11px;
    padding: 0 4px;
  }
  .br-more { text-align: center; margin: 6px 0; }
  .br-actions { display: flex; gap: 12px; align-items: center; margin-top: 10px; }
  .br-status-area { margin-top: 4px; }
  .br-status { min-height: 18px; font-size: 13px; }
  .br-status.br-error, .br-error { color: #b3261e; }
  .br-link {
    background: none;
    border: none;
    color: #0074c8;
    cursor: pointer;
    padding: 2px 4px;
    font: inherit;
    font-size: 13px;
    white-space: nowrap;
  }
  .br-link:hover { text-decoration: underline; }
  .br-item-link { color: #0074c8; font-size: 12px; text-decoration: none; }
  .br-item-link:hover { text-decoration: underline; }
  .br-profile-head { display: flex; gap: 12px; align-items: center; margin: 8px 0; }
  .br-profile-name { font-weight: 700; font-size: 16px; overflow-wrap: anywhere; }
  .br-profile-stats { color: #555; margin-bottom: 10px; }
  .br-name-editor {
    margin-bottom: 12px;
    padding: 10px;
    background: #f5f5f5;
    border: 1px solid #e8e8e8;
    border-radius: 6px;
  }
  .br-name-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .br-name-row .br-input { flex: 1 1 180px; min-width: 0; }
  .br-profile-title { font-weight: 600; border-top: 1px solid #eee; padding-top: 10px; }
  .br-profile .br-button-sub { margin-top: 10px; }
  .br-profile-loading { color: #777; }
  .br-footer { display: flex; justify-content: flex-end; margin-top: 8px; }
  .br-privacy-link { color: #777; font-size: 12px; text-decoration: none; }
  .br-privacy-link:hover { text-decoration: underline; }
  .br-root :focus-visible { outline: 2px solid #0074c8; outline-offset: 1px; }
`;

export type BadgeHandle = { destroy(): void };

type BadgeTarget = { kind: "item"; itemId: number } | { kind: "shop"; shop: string };

/**
 * 「全体評価 ★チップ」 (商品: ショップ名の横 / ショップ: ページ最上部)。
 * 押すとページ下部のレビュー一覧までスクロールする。
 */
export function mountBadge(deps: { shadowRoot: ShadowRoot; target: BadgeTarget }): BadgeHandle {
  const { shadowRoot, target } = deps;

  shadowRoot.innerHTML = "";
  const style = document.createElement("style");
  style.textContent = BADGE_CSS;
  const badge = document.createElement("button");
  badge.type = "button";
  badge.className = "brb-root";
  badge.setAttribute("aria-label", "全レビュー評価へ移動");
  const starRow = buildStars(null, 14);
  const label = document.createElement("span");
  label.className = "brb-label";
  label.textContent = "読み込み中…";
  badge.append(starRow, label);
  shadowRoot.append(style, badge);

  void (async () => {
    const res =
      target.kind === "item" ? await api.summary(target.itemId) : await api.shopSummary(target.shop);
    if (!res.ok) {
      badge.replaceChildren(buildStars(null, 14), label);
      label.className = "brb-label";
      label.textContent = "レビュー";
      return;
    }
    const { count, average } = res.data;
    if (count === 0) {
      badge.replaceChildren(buildStars(null, 14), label);
      label.className = "brb-label brb-none";
      label.textContent = "(0)";
      return;
    }
    // 5個の星を評価値ぶん塗りつぶし。平均は黒字・件数は (n) (簡素なUI)
    badge.replaceChildren(buildStars(average, 14), label);
    label.className = "brb-label";
    label.textContent = `${average?.toFixed(1) ?? "-"} (${count})`;
  })();

  badge.addEventListener("click", () => {
    const panel = document.getElementById("boothreview-panel-host");
    panel?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  return {
    destroy(): void {
      const host = shadowRoot.host;
      if (host.isConnected && host.id === "boothreview-badge-host") {
        host.remove();
      }
    },
  };
}

const BADGE_CSS = `
  .brb-root {
    all: initial;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    color: #111;
    background: none;
    border: none;
    padding: 0;
    margin: 0;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    font-size: 14px;
    font-weight: 500;
    line-height: 1.4;
    text-align: left;
  }
  .brb-label.brb-none { color: #999; }
`;
