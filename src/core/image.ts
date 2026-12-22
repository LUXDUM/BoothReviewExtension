/**
 * 添付画像の検証と自動圧縮。
 *
 * - 受け付ける形式は PNG / JPEG / WebP のみ (サーバー側でも同じ検証がある)
 * - 5MB を超える、または長辺が 1920px を超える画像は、アップロード前に
 *   canvas でリサイズ + 再エンコードして上限内に収める
 * - 透過を保つため再エンコードは WebP 優先。JPEG にする場合は白背景を敷く
 *   (透過部分が黒くなるのを防ぐ)
 * - 品質を段階的に下げ、それでも収まらなければ寸法も段階的に縮める。
 *   最終的に収まらない場合だけエラーにする
 *
 * 寸法・品質の計画部分は純粋ロジックとして切り出し、テスト可能にしている。
 */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_LONG_EDGE = 1920;
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const IMAGE_ACCEPT_ATTR = ACCEPTED_IMAGE_TYPES.join(",");

/** 形式の検証。問題なければ null、あれば表示用メッセージ */
export function validateImageType(file: { type: string }): string | null {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return "画像は PNG・JPEG・WebP のいずれかで選んでください";
  }
  return null;
}

export type ImageMeta = {
  size: number;
  width: number;
  height: number;
};

/** 圧縮が必要か (容量超過、または長辺が大きすぎる) */
export function needsCompression(meta: ImageMeta): boolean {
  return meta.size > MAX_IMAGE_BYTES || Math.max(meta.width, meta.height) > MAX_IMAGE_LONG_EDGE;
}

/** 長辺が maxLongEdge 以内になるよう縦横比を保って縮小した寸法 (拡大はしない) */
export function scaledDimensions(
  width: number,
  height: number,
  maxLongEdge: number = MAX_IMAGE_LONG_EDGE,
): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge || longEdge === 0) return { width, height };
  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export type CompressionAttempt = {
  width: number;
  height: number;
  /** canvas.toBlob の品質 (0〜1) */
  quality: number;
};

const QUALITY_STEPS = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35] as const;
/** 品質を下げても収まらないときに寸法を縮める倍率と下限 */
const SHRINK_FACTOR = 0.75;
const MIN_LONG_EDGE = 480;

/**
 * 圧縮の試行計画を順に返す。
 * まず長辺1920px以内で品質を段階的に下げ、収まらなければ寸法を
 * 0.75倍ずつ縮めながら品質を下げ直す。
 */
export function compressionAttempts(width: number, height: number): CompressionAttempt[] {
  const attempts: CompressionAttempt[] = [];
  let dims = scaledDimensions(width, height);
  for (;;) {
    for (const quality of QUALITY_STEPS) {
      attempts.push({ width: dims.width, height: dims.height, quality });
    }
    const longEdge = Math.max(dims.width, dims.height);
    if (longEdge <= MIN_LONG_EDGE) break;
    const next = scaledDimensions(
      dims.width,
      dims.height,
      Math.max(MIN_LONG_EDGE, Math.floor(longEdge * SHRINK_FACTOR)),
    );
    if (next.width === dims.width && next.height === dims.height) break;
    dims = next;
  }
  return attempts;
}

/**
 * 再エンコード形式を選ぶ。
 * 透過がありうる PNG / WebP は WebP (透過保持)、JPEG は JPEG のまま。
 */
export function chooseOutputType(inputType: string): "image/webp" | "image/jpeg" {
  return inputType === "image/jpeg" ? "image/jpeg" : "image/webp";
}

/** 圧縮後のファイル名 (拡張子を出力形式に合わせる) */
export function compressedFilename(originalName: string, outputType: string): string {
  const base = originalName.replace(/\.[^.]*$/, "") || "image";
  return `${base}.${outputType === "image/jpeg" ? "jpg" : "webp"}`;
}

export type EncodedImage = {
  blob: Blob;
  width: number;
  height: number;
};

/**
 * 計画に沿ってエンコードを試し、上限内に収まった最初の結果を返す。
 * encode は実際の canvas 描画 (テストでは差し替え可能)。
 * 収まらなければ null。
 */
export async function findFittingEncoding(
  width: number,
  height: number,
  encode: (attempt: CompressionAttempt) => Promise<Blob | null>,
  maxBytes: number = MAX_IMAGE_BYTES,
): Promise<EncodedImage | null> {
  for (const attempt of compressionAttempts(width, height)) {
    const blob = await encode(attempt);
    if (blob && blob.size <= maxBytes) {
      return { blob, width: attempt.width, height: attempt.height };
    }
  }
  return null;
}

export type PreparedImage = {
  file: File;
  /** 自動圧縮したか */
  compressed: boolean;
  originalSize: number;
  width: number;
  height: number;
};

/**
 * 選択された画像を送信可能な形にする。
 * 上限内ならそのまま、超過していれば自動圧縮する。
 * 形式不正・読み込み失敗・圧縮しても収まらない場合は Error を投げる。
 */
export async function prepareImageFile(file: File): Promise<PreparedImage> {
  const typeError = validateImageType(file);
  if (typeError) throw new Error(typeError);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("画像を読み込めませんでした。別の画像で試してください");
  }

  try {
    const { width, height } = bitmap;
    if (!needsCompression({ size: file.size, width, height })) {
      return { file, compressed: false, originalSize: file.size, width, height };
    }

    const outputType = chooseOutputType(file.type);
    const encoded = await findFittingEncoding(width, height, (attempt) =>
      encodeWithCanvas(bitmap, attempt, outputType),
    );
    if (!encoded) {
      throw new Error("画像を圧縮しても5MB以内に収まりませんでした。別の画像で試してください");
    }
    // canvas が指定形式に対応していないと別形式 (多くは PNG) で返る。
    // サーバーが受け付ける形式ならそのまま使い、ファイル名も実形式に合わせる。
    const actualType = encoded.blob.type || outputType;
    if (validateImageType({ type: actualType }) !== null) {
      throw new Error("画像を圧縮できませんでした。別の画像で試してください");
    }
    const compressedFile = new File(
      [encoded.blob],
      compressedFilename(file.name, actualType),
      { type: actualType },
    );
    return {
      file: compressedFile,
      compressed: true,
      originalSize: file.size,
      width: encoded.width,
      height: encoded.height,
    };
  } finally {
    bitmap.close();
  }
}

function encodeWithCanvas(
  bitmap: ImageBitmap,
  attempt: CompressionAttempt,
  outputType: "image/webp" | "image/jpeg",
): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = attempt.width;
  canvas.height = attempt.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  if (outputType === "image/jpeg") {
    // JPEG は透過を持てないため、白背景を敷いて黒化を防ぐ
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, attempt.width, attempt.height);
  }
  ctx.drawImage(bitmap, 0, 0, attempt.width, attempt.height);
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), outputType, attempt.quality);
  });
}

/** サイズ表示 (例: 1.2MB / 340KB) */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}
