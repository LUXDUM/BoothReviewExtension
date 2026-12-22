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
  it("carries fields and a file through serialization", async () => {
    const file = new File([new Uint8Array([1, 2, 3, 250])], "shot.png", {
      type: "image/png",
    });
    const payload = await buildMultipartPayload(
      { rating: "5", body: "良い", shop: "example" },
      { fieldName: "image", file },
    );
    // メッセージとして送れる形 (JSON化しても壊れない) であること
    const revived = JSON.parse(JSON.stringify(payload)) as typeof payload;
    const form = multipartPayloadToFormData(revived);
    expect(form.get("rating")).toBe("5");
    expect(form.get("body")).toBe("良い");
    expect(form.get("shop")).toBe("example");
    const sent = form.get("image") as File;
    expect(sent.name).toBe("shot.png");
    expect(sent.type).toBe("image/png");
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 250]),
    );
  });

  it("supports payloads without a file (removeImage etc.)", async () => {
    const payload = await buildMultipartPayload({
      rating: "4",
      body: "本文",
      removeImage: "true",
    });
    const form = multipartPayloadToFormData(payload);
    expect(form.get("removeImage")).toBe("true");
    expect(form.get("image")).toBeNull();
  });
});
