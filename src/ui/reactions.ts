import { REACTION_EMOJIS, normalizeReactions } from "../core/review";
import type { ApiReaction } from "../shared/types";

/**
 * レビュー下のリアクションUI (チップ + 追加ピッカー)。
 * パネル (Shadow DOM) とポップアップで共用し、見た目はそれぞれのCSSで
 * .br-reactions 系クラスに定義する。
 *
 * onToggle はトグル後の集計を返す。ログイン誘導でキャンセルされた場合や
 * エラー時は null を返し、表示は変えない。
 */

export type ReactionRowHandle = {
  element: HTMLElement;
  setReactions(reactions: readonly ApiReaction[] | null | undefined): void;
};

export function buildReactionRow(
  initial: readonly ApiReaction[] | null | undefined,
  onToggle: (emoji: string) => Promise<ApiReaction[] | null>,
): ReactionRowHandle {
  let reactions = normalizeReactions(initial);
  let pickerOpen = false;
  let pending = false;

  const root = document.createElement("div");
  root.className = "br-reactions";

  function render(): void {
    root.replaceChildren();

    for (const reaction of reactions) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = reaction.reacted
        ? "br-reaction-chip br-reaction-chip-on"
        : "br-reaction-chip";
      chip.textContent = `${reaction.emoji} ${reaction.count}`;
      chip.disabled = pending;
      chip.setAttribute("aria-pressed", reaction.reacted ? "true" : "false");
      chip.setAttribute(
        "aria-label",
        reaction.reacted
          ? `${reaction.emoji} のリアクションを取り消す (${reaction.count}件)`
          : `${reaction.emoji} でリアクションする (${reaction.count}件)`,
      );
      chip.addEventListener("click", () => void toggle(reaction.emoji));
      root.append(chip);
    }

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "br-reaction-add";
    addBtn.textContent = "＋";
    addBtn.disabled = pending;
    addBtn.setAttribute("aria-label", "リアクションを追加");
    addBtn.setAttribute("aria-expanded", pickerOpen ? "true" : "false");
    addBtn.addEventListener("click", () => {
      pickerOpen = !pickerOpen;
      render();
    });
    root.append(addBtn);

    if (pickerOpen) {
      const picker = document.createElement("div");
      picker.className = "br-reaction-picker";
      picker.setAttribute("role", "group");
      picker.setAttribute("aria-label", "リアクションを選ぶ");
      for (const emoji of REACTION_EMOJIS) {
        const option = document.createElement("button");
        option.type = "button";
        const reacted = reactions.some((r) => r.emoji === emoji && r.reacted);
        option.className = reacted
          ? "br-reaction-option br-reaction-chip-on"
          : "br-reaction-option";
        option.textContent = emoji;
        option.disabled = pending;
        option.setAttribute("aria-pressed", reacted ? "true" : "false");
        option.setAttribute("aria-label", `${emoji} でリアクションする`);
        option.addEventListener("click", () => void toggle(emoji));
        picker.append(option);
      }
      root.append(picker);
    }
  }

  async function toggle(emoji: string): Promise<void> {
    if (pending) return;
    pending = true;
    pickerOpen = false;
    render();
    try {
      const next = await onToggle(emoji);
      if (next) reactions = normalizeReactions(next);
    } finally {
      pending = false;
      render();
    }
  }

  render();

  return {
    element: root,
    setReactions(next) {
      reactions = normalizeReactions(next);
      render();
    },
  };
}
