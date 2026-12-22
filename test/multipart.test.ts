import { describe, expect, it } from "vitest";
import {
  arrayBufferToBase64,
  base64ToBytes,
  buildMultipartPayload,
  multipartPayloadToFormData,
} from "../src/shared/multipart.js";

describe("base64 round trip", () => {
  it("restores arbitrary binary data", () => {
    const bytes = new Uint8Array(256 * 40);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    const restored = base64ToBytes(arrayBufferToBase64(bytes.buffer as ArrayBuffer));
    expect(restored).toEqual(bytes);
  });

  it("handles empty data", () => {
    expect(arrayBufferToBase64(new ArrayBuffer(0))).toBe("");
    expect(base64ToBytes("")).toEqual(new Uint8Array(0));
  });
});

describe("buildMultipartPayload / multipartPayloadToFormData", () => {
  it("carries fields and multiple same-name files through serialization", async () => {
    const files = [
      new File([new Uint8Array([1, 2, 3, 250])], "a.png", { type: "image/png" }),
      new File([new Uint8Array([9, 8])], "b.webp", { type: "image/webp" }),
      new File(["jpeg"], "c.jpg", { type: "image/jpeg" }),
    ];
    const payload = await buildMultipartPayload(
      { rating: "5", body: "良い", shop: "example" },
      files.map((file) => ({ fieldName: "image", file })),
    );
    // メッセージとして送れる形 (JSON化しても壊れない) であること
    const revived = JSON.parse(JSON.stringify(payload)) as typeof payload;
    const form = multipartPayloadToFormData(revived);
    expect(form.get("rating")).toBe("5");
    expect(form.get("body")).toBe("良い");
    expect(form.get("shop")).toBe("example");
    const sent = form.getAll("image") as File[];
    expect(sent.map((f) => f.name)).toEqual(["a.png", "b.webp", "c.jpg"]);
    expect(sent.map((f) => f.type)).toEqual(["image/png", "image/webp", "image/jpeg"]);
    expect(new Uint8Array(await (sent[0] as File).arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 250]),
    );
    expect(new Uint8Array(await (sent[1] as File).arrayBuffer())).toEqual(
      new Uint8Array([9, 8]),
    );
  });

  it("supports payloads without files and keeps an empty keepImageIds", async () => {
    const payload = await buildMultipartPayload({
      rating: "4",
      body: "本文",
      keepImageIds: "",
    });
    expect(payload.files).toBeUndefined();
    const form = multipartPayloadToFormData(payload);
    // 空文字 = 既存画像を全削除 (フィールド自体は送る)
    expect(form.get("keepImageIds")).toBe("");
    expect(form.getAll("image")).toEqual([]);
  });
});
