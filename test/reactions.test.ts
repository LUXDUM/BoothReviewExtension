// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { buildReactionRow } from "../src/ui/reactions.js";
import type { ApiReaction } from "../src/shared/types.js";

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("buildReactionRow", () => {
  it("renders chips in allowed-set order with reacted highlighted", () => {
    const row = buildReactionRow(
      [
        { emoji: "🎉", count: 1, reacted: false },
        { emoji: "👍", count: 3, reacted: true },
      ],
      async () => null,
    );
    const chips = row.element.querySelectorAll(".br-reaction-chip");
    expect([...chips].map((c) => c.textContent)).toEqual(["👍 3", "🎉 1"]);
    expect(chips[0]?.classList.contains("br-reaction-chip-on")).toBe(true);
    expect(chips[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(chips[1]?.classList.contains("br-reaction-chip-on")).toBe(false);
  });

  it("opens a picker with the six allowed emoji", () => {
    const row = buildReactionRow([], async () => null);
    const add = row.element.querySelector<HTMLButtonElement>(".br-reaction-add");
    expect(add?.textContent).toBe("＋");
    add?.click();
    const options = row.element.querySelectorAll(".br-reaction-option");
    expect([...options].map((o) => o.textContent)).toEqual([
      "👍",
      "❤️",
      "😂",
      "😮",
      "😢",
      "🎉",
    ]);
  });

  it("toggles via the callback and re-renders from the response", async () => {
    const onToggle = vi.fn(
      async (emoji: string): Promise<ApiReaction[]> =>
        emoji === "👍" ? [{ emoji: "👍", count: 4, reacted: true }] : [],
    );
    const row = buildReactionRow([{ emoji: "👍", count: 3, reacted: false }], onToggle);
    row.element.querySelector<HTMLButtonElement>(".br-reaction-chip")?.click();
    await flush();
    expect(onToggle).toHaveBeenCalledWith("👍");
    const chip = row.element.querySelector(".br-reaction-chip");
    expect(chip?.textContent).toBe("👍 4");
    expect(chip?.classList.contains("br-reaction-chip-on")).toBe(true);
  });

  it("keeps the display when the toggle is cancelled (null response)", async () => {
    const row = buildReactionRow(
      [{ emoji: "❤️", count: 2, reacted: false }],
      async () => null,
    );
    row.element.querySelector<HTMLButtonElement>(".br-reaction-chip")?.click();
    await flush();
    expect(row.element.querySelector(".br-reaction-chip")?.textContent).toBe("❤️ 2");
  });

  it("removes a chip when the response no longer contains it", async () => {
    const row = buildReactionRow(
      [{ emoji: "👍", count: 1, reacted: true }],
      async () => [],
    );
    row.element.querySelector<HTMLButtonElement>(".br-reaction-chip")?.click();
    await flush();
    expect(row.element.querySelectorAll(".br-reaction-chip")).toHaveLength(0);
    expect(row.element.querySelector(".br-reaction-add")).not.toBeNull();
  });
});
