import { afterEach, describe, expect, it, vi } from "vitest";
import { posthogUpstreamUrl, proxyPostHogRequest } from "./posthog-proxy.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("posthogUpstreamUrl", () => {
  it("builds the upstream URL and strips the routing param", () => {
    expect(posthogUpstreamUrl("e/", "?__ph=e%2F")).toBe("https://us.i.posthog.com/e/");
    expect(posthogUpstreamUrl("decide/", "?__ph=decide%2F&v=3")).toBe(
      "https://us.i.posthog.com/decide/?v=3",
    );
  });

  it("rejects traversal, absolute, and empty subpaths", () => {
    expect(posthogUpstreamUrl("../admin", "")).toBeNull();
    expect(posthogUpstreamUrl("e/../../x", "")).toBeNull();
    expect(posthogUpstreamUrl("/etc/passwd", "")).toBeNull();
    expect(posthogUpstreamUrl("", "")).toBeNull();
  });
});

describe("proxyPostHogRequest", () => {
  it("forwards method, body, and content type, and returns the upstream response", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ status: "Ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const req = new Request("https://app.example/api/ingest/posthog?__ph=batch%2F", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ batch: [] }),
    });
    const res = await proxyPostHogRequest(req);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(JSON.stringify({ status: "Ok" }));
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe("https://us.i.posthog.com/batch/");
    expect(calledInit.method).toBe("POST");
    expect(new Headers(calledInit.headers).get("content-type")).toBe("application/json");
    expect(new TextDecoder().decode(calledInit.body as ArrayBuffer)).toContain("batch");
  });

  it("returns a null body for a 204 upstream response instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    const req = new Request("https://app.example/api/ingest/posthog?__ph=e%2F&beacon=1", {
      method: "POST",
      body: "{}",
    });
    const res = await proxyPostHogRequest(req);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("rejects an invalid subpath without calling upstream", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const req = new Request("https://app.example/api/ingest/posthog?__ph=..%2Fsecret", {
      method: "POST",
      body: "{}",
    });
    const res = await proxyPostHogRequest(req);
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
