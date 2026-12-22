import type { MultipartPayload } from "./types";

/**
 * multipart/form-data の直列化 / 復元。
 *
 * chrome.runtime.sendMessage では FormData や File をそのまま送れないため、
 * content script 側でファイル内容を base64 化してメッセージに載せ、
 * background 側で Blob + FormData を再構成して fetch する。
 * 認証トークンは background だけが扱い、content script には渡らない。
 */

const BASE64_CHUNK = 0x8000;

/** ArrayBuffer → base64 (大きな画像でもスタックを溢れさせないよう分割する) */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
}

/** base64 → Uint8Array */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** フィールドと任意のファイルから直列化ペイロードを作る (content script 側) */
export async function buildMultipartPayload(
  fields: Record<string, string>,
  file?: { fieldName: string; file: File } | null,
): Promise<MultipartPayload> {
  if (!file) return { fields };
  const buffer = await file.file.arrayBuffer();
  return {
    fields,
    file: {
      name: file.fieldName,
      filename: file.file.name,
      contentType: file.file.type,
      dataBase64: arrayBufferToBase64(buffer),
    },
  };
}

/** 直列化ペイロードから FormData を再構成する (background 側) */
export function multipartPayloadToFormData(payload: MultipartPayload): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(payload.fields)) {
    form.append(name, value);
  }
  if (payload.file) {
    const bytes = base64ToBytes(payload.file.dataBase64);
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: payload.file.contentType,
    });
    form.append(payload.file.name, blob, payload.file.filename);
  }
  return form;
}
