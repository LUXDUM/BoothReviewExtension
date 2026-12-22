import { afterEach, describe, expect, it } from "vitest";
import { api } from "../src/ui/api.js";
import type { ApiRequestMessage } from "../src/shared/types.js";

/** chrome.runtime.sendMessage を差し替えて、background へ送るメッセージを捕捉する */
function captureMessages(responseData: unknown = {}): ApiRequestMessage[] {
  const sent: ApiRequestMessage[] = [];
  const runtime = {
    lastError: undefined,
    sendMessage(message: ApiRequestMessage, callback: (response: unknown) => void) {
      sent.push(message);
      callback({
        type: "api-response",
        requestId: message.requestId,
        ok: true,
        status: 200,
        data: responseData,
      });
    },
  };
  (globalThis as { chrome?: unknown }).chrome = { runtime };
  return sent;
}

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe("api list sort", () => {
  it("passes the sort parameter for item and shop lists", async () => {
    const sent = captureMessages({ reviews: [], page: 1, perPage: 20, total: 0, totalPages: 1 });
    await api.list(123, 2, "rating_desc");
    await api.shopList("example", 1, "rating_asc");
    await api.list(123, 1);
    expect(sent[0]?.path).toBe("/v1/items/123/reviews?page=2&sort=rating_desc");
    expect(sent[1]?.path).toBe("/v1/shops/example/reviews?page=1&sort=rating_asc");
    expect(sent[2]?.path).toBe("/v1/items/123/reviews?page=1&sort=newest");
  });
});

describe("api display name / reactions", () => {
  it("PATCHes /v1/me with the display name (null resets)", async () => {
    const sent = captureMessages({ user: {} });
    await api.updateDisplayName("新しい名前");
    await api.updateDisplayName(null);
    expect(sent[0]).toMatchObject({
      method: "PATCH",
      path: "/v1/me",
      body: { displayName: "新しい名前" },
    });
    expect(sent[1]).toMatchObject({ body: { displayName: null } });
  });

  it("POSTs the reaction toggle", async () => {
    const sent = captureMessages({ reactions: [] });
    await api.react(42, "👍");
    expect(sent[0]).toMatchObject({
      method: "POST",
      path: "/v1/reviews/42/reactions",
      body: { emoji: "👍" },
    });
  });
});

describe("api post / patch multipart", () => {
  it("sends rating, body, shop and the image as a serialized multipart payload", async () => {
    const sent = captureMessages({ review: { id: 1 } });
    const image = new File([new Uint8Array([9, 8, 7])], "shot.webp", {
      type: "image/webp",
    });
    await api.post(123, { rating: 5, body: "良い", shop: "example", image });
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.path).toBe("/v1/items/123/reviews");
    expect(sent[0]?.body).toBeUndefined();
    expect(sent[0]?.multipart?.fields).toEqual({
      rating: "5",
      body: "良い",
      shop: "example",
    });
    expect(sent[0]?.multipart?.file?.name).toBe("image");
    expect(sent[0]?.multipart?.file?.filename).toBe("shot.webp");
    expect(sent[0]?.multipart?.file?.contentType).toBe("image/webp");
    expect(atob(sent[0]?.multipart?.file?.dataBase64 ?? "")).toBe("\x09\x08\x07");
  });

  it("sends removeImage on patch when no replacement image is given", async () => {
    const sent = captureMessages({ review: { id: 1 } });
    await api.patch(42, { rating: 4, body: "更新", removeImage: true });
    expect(sent[0]?.method).toBe("PATCH");
    expect(sent[0]?.path).toBe("/v1/reviews/42");
    expect(sent[0]?.multipart?.fields).toEqual({
      rating: "4",
      body: "更新",
      removeImage: "true",
    });
    expect(sent[0]?.multipart?.file).toBeUndefined();
  });

  it("does not send removeImage when a replacement image is given", async () => {
    const sent = captureMessages({ review: { id: 1 } });
    const image = new File(["x"], "new.png", { type: "image/png" });
    await api.patch(42, { rating: 4, body: "更新", image, removeImage: true });
    expect(sent[0]?.multipart?.fields.removeImage).toBeUndefined();
    expect(sent[0]?.multipart?.file?.filename).toBe("new.png");
  });
});
