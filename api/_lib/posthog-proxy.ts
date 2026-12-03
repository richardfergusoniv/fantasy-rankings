// First-party proxy for PostHog ingestion. The browser SDK points at
// /ingest on our own domain (see frontend/src/posthog.ts); vercel.json
// rewrites those requests to /api/ingest/posthog?__ph=<subpath> and this
// handler forwards them to the PostHog ingestion host. The direct external
// rewrite to us.i.posthog.com never engaged in production (GETs fell
// through to the SPA fallback and POSTs got the static server's 405), so
// ingestion goes through this function route instead, which preserves the
// method and body. The asset rewrites (/ingest/static, /ingest/array)
// still proxy externally; they verified working.

const POSTHOG_INGEST_HOST = "https://us.i.posthog.com";
const SUBPATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_\-.]*$/;

export function posthogUpstreamUrl(subpath: string, search: string): string | null {
  if (!SUBPATH_PATTERN.test(subpath) || subpath.includes("..")) return null;
  const params = new URLSearchParams(search);
  params.delete("__ph");
  const query = params.toString();
  return `${POSTHOG_INGEST_HOST}/${subpath}${query ? `?${query}` : ""}`;
}

export async function proxyPostHogRequest(req: Request): Promise<Response> {
  const url = new URL(req.url, "https://localhost");
  const subpath = url.searchParams.get("__ph") ?? "";
  const upstream = posthogUpstreamUrl(subpath, url.search);
  if (!upstream) {
    return new Response(JSON.stringify({ ok: false, error: "Invalid ingest path." }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  const headers = new Headers();
  for (const name of ["content-type", "content-encoding", "user-agent"]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const forwardedFor = req.headers.get("x-forwarded-for");
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);
  const init: RequestInit = { method: req.method, headers };
  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = await req.arrayBuffer();
  }
  const res = await fetch(upstream, init);
  const responseHeaders = new Headers();
  for (const name of ["content-type", "cache-control"]) {
    const value = res.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  // Null-body statuses (PostHog answers beacon sends with 204) reject any
  // body in the Response constructor, even an empty buffer.
  if (res.status === 204 || res.status === 304) {
    return new Response(null, { status: res.status, headers: responseHeaders });
  }
  return new Response(await res.arrayBuffer(), { status: res.status, headers: responseHeaders });
}
