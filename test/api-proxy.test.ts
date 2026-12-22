import { describe, expect, it, vi } from "vitest";
import { handleApiRequest, requiresAuth } from "../src/core/api-proxy.js";
import type { AuthSession } from "../src/core/auth.js";
import type { ApiRequestMessage, ApiUser } from "../src/shared/types.js";

const user: ApiUser = {
  id: 1,
  displayName: "たかだん",
  avatarUrl: null,
  customDisplayName: null,
};
const session: AuthSession = {
  token: "secret-token",
  user,
  expiresAt: "2027-01-01T00:00:00.000Z",
};

type FetchCall = { url: string; init: RequestInit };

function makeDeps(opts: {
  loggedIn: boolean;
  responses: Response[];
}) {
  const calls: FetchCall[] = [];
  const queue = [...opts.responses];
  const clearSession = vi.fn(async () => undefined);
  const updateSessionUser = vi.fn(async (_user: ApiUser) => undefined);
  const deps = {
    getSession: async () => (opts.loggedIn ? session : null),
    clearSession,
    updateSessionUser,
    fetchFn: (async (url: string | URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      const next = queue.shift();
      if (!next) throw new Error("unexpected fetch");
      return next;
    }) as typeof fetch,
  };
  return { deps, calls, clearSession, updateSessionUser };
}

function jsonResponse(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function msg(partial: Partial<ApiRequestMessage>): ApiRequestMessage {
  return {
    type: "api-request",
    requestId: "req-1",
    method: "GET",
    path: "/v1/items/1/reviews?page=1&sort=newest",
    ...partial,
  };
}

function authHeader(call: FetchCall): string | undefined {
  return (call.init.headers as Record<string, string>)["authorization"];
}

describe("requiresAuth", () => {
  it("classifies public GETs vs authenticated requests", () => {
    expect(requiresAuth("GET", "/v1/items/1/reviews")).toBe(false);
    expect(requiresAuth("GET", "/v1/shops/example/reviews")).toBe(false);
    expect(requiresAuth("GET", "/v1/items/ratings")).toBe(false);
    expect(requiresAuth("GET", "/v1/me")).toBe(true);
    expect(requiresAuth("GET", "/v1/me/reviews")).toBe(true);
    expect(requiresAuth("POST", "/v1/reviews/1/reactions")).toBe(true);
    expect(requiresAuth("PATCH", "/v1/me")).toBe(true);
  });
});

describe("handleApiRequest auth attachment", () => {
  it("attaches Bearer to public GETs while logged in (for reacted flags)", async () => {
    const { deps, calls } = makeDeps({
      loggedIn: true,
      responses: [jsonResponse(200, { reviews: [] })],
    });
    const res = await handleApiRequest(msg({}), deps);
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(authHeader(calls[0] as FetchCall)).toBe("Bearer secret-token");
  });

  it("does not attach Bearer when logged out", async () => {
    const { deps, calls } = makeDeps({
      loggedIn: false,
      responses: [jsonResponse(200, { reviews: [] })],
    });
    const res = await handleApiRequest(msg({}), deps);
    expect(res.ok).toBe(true);
    expect(authHeader(calls[0] as FetchCall)).toBeUndefined();
  });

  it("retries public GETs without auth after a 401 and clears the session", async () => {
    const { deps, calls, clearSession } = makeDeps({
      loggedIn: true,
      responses: [
        jsonResponse(401, { error: { code: "unauthorized", message: "x" } }),
        jsonResponse(200, { reviews: [] }),
      ],
    });
    const res = await handleApiRequest(msg({}), deps);
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(authHeader(calls[1] as FetchCall)).toBeUndefined();
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it("does not retry authenticated requests after a 401", async () => {
    const { deps, calls, clearSession } = makeDeps({
      loggedIn: true,
      responses: [jsonResponse(401, { error: { code: "unauthorized", message: "x" } })],
    });
    const res = await handleApiRequest(
      msg({ method: "POST", path: "/v1/reviews/1/reactions", body: { emoji: "👍" } }),
      deps,
    );
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it("rejects non-API origins without fetching", async () => {
    const { deps, calls } = makeDeps({ loggedIn: true, responses: [] });
    const res = await handleApiRequest(
      msg({ path: "https://example.com/v1/me" }),
      deps,
    );
    expect(res.ok).toBe(false);
    expect(res.networkError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("handleApiRequest multipart", () => {
  it("rebuilds FormData with fields and multiple image files", async () => {
    const { deps, calls } = makeDeps({
      loggedIn: true,
      responses: [jsonResponse(201, { review: { id: 1 } })],
    });
    const res = await handleApiRequest(
      msg({
        method: "PATCH",
        path: "/v1/reviews/42",
        multipart: {
          fields: { rating: "5", body: "良い", keepImageIds: "10" },
          files: [
            {
              name: "image",
              filename: "a.webp",
              contentType: "image/webp",
              dataBase64: btoa("\x01\x02\x03"),
            },
            {
              name: "image",
              filename: "b.png",
              contentType: "image/png",
              dataBase64: btoa("\x04\x05"),
            },
          ],
        },
      }),
      deps,
    );
    expect(res.ok).toBe(true);
    const call = calls[0] as FetchCall;
    expect(authHeader(call)).toBe("Bearer secret-token");
    // boundary 付き content-type は fetch に任せるため手で付けない
    expect(
      (call.init.headers as Record<string, string>)["content-type"],
    ).toBeUndefined();
    const form = call.init.body as FormData;
    expect(form.get("rating")).toBe("5");
    expect(form.get("body")).toBe("良い");
    expect(form.get("keepImageIds")).toBe("10");
    const sent = form.getAll("image") as File[];
    expect(sent.map((f) => f.name)).toEqual(["a.webp", "b.png"]);
    expect(sent.map((f) => f.type)).toEqual(["image/webp", "image/png"]);
    expect(new Uint8Array(await (sent[0] as File).arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(new Uint8Array(await (sent[1] as File).arrayBuffer())).toEqual(
      new Uint8Array([4, 5]),
    );
  });
});

describe("handleApiRequest session user sync", () => {
  it("updates the stored user after PATCH /v1/me", async () => {
    const updated: ApiUser = { ...user, displayName: "新しい名前", customDisplayName: "新しい名前" };
    const { deps, updateSessionUser } = makeDeps({
      loggedIn: true,
      responses: [jsonResponse(200, { user: updated })],
    });
    const res = await handleApiRequest(
      msg({ method: "PATCH", path: "/v1/me", body: { displayName: "新しい名前" } }),
      deps,
    );
    expect(res.ok).toBe(true);
    expect(updateSessionUser).toHaveBeenCalledWith(updated);
  });

  it("updates the stored user after GET /v1/me", async () => {
    const { deps, updateSessionUser } = makeDeps({
      loggedIn: true,
      responses: [jsonResponse(200, { user, stats: { reviewCount: 0, averageRating: null } })],
    });
    await handleApiRequest(msg({ path: "/v1/me" }), deps);
    expect(updateSessionUser).toHaveBeenCalledWith(user);
  });
});
