import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES,
  chooseOutputType,
  compressedFilename,
  compressionAttempts,
  findFittingEncoding,
  formatBytes,
  needsCompression,
  scaledDimensions,
  validateImageType,
} from "../src/core/image.js";

describe("validateImageType", () => {
  it("accepts png / jpeg / webp only", () => {
    expect(validateImageType({ type: "image/png" })).toBeNull();
    expect(validateImageType({ type: "image/jpeg" })).toBeNull();
    expect(validateImageType({ type: "image/webp" })).toBeNull();
    expect(validateImageType({ type: "image/gif" })).not.toBeNull();
    expect(validateImageType({ type: "" })).not.toBeNull();
  });
});

describe("needsCompression", () => {
  it("is false within the size and dimension limits", () => {
    expect(needsCompression({ size: MAX_IMAGE_BYTES, width: 1920, height: 1080 })).toBe(false);
    expect(needsCompression({ size: 1000, width: 800, height: 600 })).toBe(false);
  });

  it("is true when over 5MB or the long edge is too large", () => {
    expect(needsCompression({ size: MAX_IMAGE_BYTES + 1, width: 800, height: 600 })).toBe(true);
    expect(needsCompression({ size: 1000, width: 3840, height: 2160 })).toBe(true);
    expect(needsCompression({ size: 1000, width: 600, height: 1921 })).toBe(true);
  });
});

describe("scaledDimensions", () => {
  it("shrinks the long edge to the limit keeping the aspect ratio", () => {
    expect(scaledDimensions(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(scaledDimensions(1080, 3840)).toEqual({ width: 540, height: 1920 });
  });

  it("never upscales", () => {
    expect(scaledDimensions(800, 600)).toEqual({ width: 800, height: 600 });
    expect(scaledDimensions(1920, 100)).toEqual({ width: 1920, height: 100 });
  });
});

describe("compressionAttempts", () => {
  it("starts at the capped size with descending quality, then shrinks dimensions", () => {
    const attempts = compressionAttempts(3840, 2160);
    expect(attempts[0]).toEqual({ width: 1920, height: 1080, quality: 0.85 });
    const qualities = attempts.slice(0, 6).map((a) => a.quality);
    expect(qualities).toEqual([0.85, 0.75, 0.65, 0.55, 0.45, 0.35]);
    // 品質を下げ切ったら寸法を縮めて品質を戻す
    expect(attempts[6]?.width).toBeLessThan(1920);
    expect(attempts[6]?.quality).toBe(0.85);
    // 下限の長辺までで止まる
    const last = attempts[attempts.length - 1];
    expect(Math.max(last?.width ?? 0, last?.height ?? 0)).toBeLessThanOrEqual(480);
  });

  it("keeps small images at their original size", () => {
    const attempts = compressionAttempts(800, 600);
    expect(attempts[0]).toEqual({ width: 800, height: 600, quality: 0.85 });
  });
});

describe("findFittingEncoding", () => {
  it("returns the first encoding that fits the limit", async () => {
    const tried: number[] = [];
    const result = await findFittingEncoding(3840, 2160, async (attempt) => {
      tried.push(attempt.quality);
      // 品質 0.65 以下で上限内に収まる想定
      const size = attempt.quality <= 0.65 ? 1024 : MAX_IMAGE_BYTES + 1;
      return new Blob([new Uint8Array(size)], { type: "image/webp" });
    });
    expect(tried).toEqual([0.85, 0.75, 0.65]);
    expect(result?.width).toBe(1920);
    expect(result?.blob.size).toBe(1024);
  });

  it("shrinks dimensions when quality alone is not enough", async () => {
    const result = await findFittingEncoding(3840, 2160, async (attempt) => {
      const size = attempt.width <= 1440 ? 2048 : MAX_IMAGE_BYTES + 1;
      return new Blob([new Uint8Array(size)], { type: "image/webp" });
    });
    expect(result?.width).toBe(1440);
  });

  it("returns null when nothing fits", async () => {
    const result = await findFittingEncoding(800, 600, async () =>
      new Blob([new Uint8Array(MAX_IMAGE_BYTES + 1)], { type: "image/webp" }),
    );
    expect(result).toBeNull();
  });

  it("skips failed encodes", async () => {
    let calls = 0;
    const result = await findFittingEncoding(800, 600, async () => {
      calls += 1;
      return calls < 3 ? null : new Blob(["ok"], { type: "image/webp" });
    });
    expect(result?.blob.size).toBe(2);
  });
});

describe("chooseOutputType / compressedFilename / formatBytes", () => {
  it("prefers webp to keep transparency, jpeg stays jpeg", () => {
    expect(chooseOutputType("image/png")).toBe("image/webp");
    expect(chooseOutputType("image/webp")).toBe("image/webp");
    expect(chooseOutputType("image/jpeg")).toBe("image/jpeg");
  });

  it("rewrites the extension to the output type", () => {
    expect(compressedFilename("shot.png", "image/webp")).toBe("shot.webp");
    expect(compressedFilename("shot.PNG", "image/jpeg")).toBe("shot.jpg");
    expect(compressedFilename("noext", "image/webp")).toBe("noext.webp");
  });

  it("formats sizes for display", () => {
    expect(formatBytes(512)).toBe("512B");
    expect(formatBytes(2048)).toBe("2KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0MB");
  });
});
