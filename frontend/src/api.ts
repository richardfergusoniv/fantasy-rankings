/**
 * Typed fetch client for the Vercel API routes.
 *
 * Return types are the payloads the route handlers validate with zod.
 * `ApiResponse<typeof api, "getDashboard">` is that method's resolved value,
 * which is how the UI names dashboard, news, and chart data.
 *
 *   api.getDashboard({ force: true }) → GET /api/dashboard?force=true
 */

import type { BoomBustHistory, BoomBustRanges } from "../../api/boom-bust/[type]";
import type { MatchupBoxScore } from "../../api/_lib/box-score";
import type { SavedChartView, SavedChartViewInput } from "../../api/chart-views";
import type { Dashboard, DashboardSection } from "../../api/_lib/dashboard-schemas";
import type { DraftCenter } from "../../api/draft-center";
import type { DraftGradeResponse } from "../../api/_lib/draft-grade";
import type { TradeIdeasResponse } from "../../api/_lib/trade-ideas";
import type { PfnTables, TeamWeekStats } from "../../api/_lib/pfn-tables";
import type { PlayerNews } from "../../api/player-news";
import type { LeagueWeeklyPerformance } from "../../api/_lib/league-weekly-performance";
import type { ProjectedStandings } from "../../api/_lib/projected-standings";
import type { SeasonReview } from "../../api/_lib/season-review";
import type { HistoricalTrades } from "../../api/_lib/trades";
import type { ValueHistory } from "../../api/_lib/value-history";
import { getAccessToken } from "./supabase";

type ApiMethod<T> = T extends (...args: never[]) => Promise<infer R> ? R : never;

export type ApiResponse<TApi, K extends keyof TApi> = ApiMethod<TApi[K]>;

export class DashboardSnapshotConflict extends Error {}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Attach the signed-in user's Supabase token (when available) so the API
  // can scope data per user. Harmless while a route ignores it.
  const token = await getAccessToken();
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  if (token && !headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
  const res = await fetch(path, {
    ...init,
    headers,
  });
  if (res.status === 409 && path.startsWith("/api/dashboard/section?")) {
    throw new DashboardSnapshotConflict("Dashboard snapshot changed.");
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`API ${res.status} ${path}: ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

export function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

type VersionedDashboardSection = DashboardSection & { snapshotVersion?: string };

// Call sites still pass `{}` for no-argument reads. The value is ignored.
type EmptyArgs = Record<string, never>;

export const api = {
  getDashboard: async (args: { force?: boolean } = {}): Promise<Dashboard> => {
    // no-store: the browser must not keep a per-user body. Repeat loads are
    // served from the server's versioned runtime cache, which a new snapshot
    // replaces without a CDN purge.
    const body = await request<{ dashboard: Dashboard }>(
      `/api/dashboard${buildQuery({ force: args.force })}`,
      { cache: "no-store" },
    );
    return body.dashboard;
  },

  /**
   * The refresh button's load: a forced dashboard request that also reports
   * whether the server-side resync fell back to the previous snapshot
   * (`resync: "failed"` in the body), so the UI can say the refresh failed
   * instead of silently showing stale data as if it were fresh.
   */
  refreshDashboard: async (): Promise<{ dashboard: Dashboard; resyncFailed: boolean }> => {
    const body = await request<{ dashboard: Dashboard; resync?: string }>(
      `/api/dashboard${buildQuery({ force: true })}`,
      { cache: "no-store" },
    );
    return { dashboard: body.dashboard, resyncFailed: body.resync === "failed" };
  },

  getDashboardSection: (args: {
    section: DashboardSection["section"];
    /** Restart a failed background build instead of reporting the failure again. */
    retryBuild?: boolean;
    /** Required snapshot (`asOf`) when provided. */
    v?: string;
  }): Promise<VersionedDashboardSection> => request(
    `/api/dashboard/section${buildQuery(args)}`,
    { cache: "no-store" },
  ),

  /** One request for many sections: the bootstrap fan-in for the dashboard. */
  getDashboardSections: (args: {
    sections: DashboardSection["section"][];
    retryBuild?: boolean;
    v?: string;
    fresh?: boolean;
  }): Promise<{
    sections: Partial<Record<DashboardSection["section"], VersionedDashboardSection>>;
    snapshotVersion: string | null;
  }> => request(
    `/api/dashboard/section${buildQuery({ sections: args.sections.join(","), retryBuild: args.retryBuild, v: args.v, fresh: args.fresh })}`,
    { cache: "no-store" },
  ),

  getDraftCenter: (args: { force?: boolean } = {}): Promise<DraftCenter> =>
    request(`/api/draft-center${buildQuery({ force: args.force })}`),

  getBoomBustRanges: (args: {
    leagueId: string;
    position: string;
    playerIds: string[];
  }): Promise<BoomBustRanges> =>
    request(`/api/boom-bust/ranges${buildQuery({
      leagueId: args.leagueId,
      position: args.position,
      playerIds: args.playerIds.join(","),
    })}`),

  getBoomBustHistory: (args: {
    leagueId: string;
    playerId: string;
    position: string;
    view: "season" | "last3";
  }): Promise<BoomBustHistory> => request(`/api/boom-bust/history${buildQuery(args)}`),

  getValueHistory: (args: {
    formatKey: string;
    playerIds: string[];
  }): Promise<ValueHistory> =>
    request(`/api/value-history${buildQuery({
      formatKey: args.formatKey,
      playerIds: args.playerIds.join(","),
    })}`),

  getHistoricalTrades: (args: {
    leagueId: string;
    refresh?: boolean;
    season?: number;
  }): Promise<HistoricalTrades> => request(`/api/trades/history${buildQuery(args)}`),

  getLeagueWeeklyPerformance: (args: { leagueId: string }): Promise<LeagueWeeklyPerformance> =>
    request(`/api/data/league-weekly-performance${buildQuery(args)}`),

  getProjectedStandings: (args: { leagueId: string }): Promise<ProjectedStandings> =>
    request(`/api/data/projected-standings${buildQuery(args)}`),

  /** The season looked back on for one team: reasonable start/sit misses, loss causes, and the corrected season. */
  getSeasonReview: (args: { leagueId: string; rosterId?: number }): Promise<SeasonReview> =>
    request(`/api/data/season-review${buildQuery(args)}`),

  getDraftGrade: (args: { leagueId: string; kind?: "rookie" | "startup"; season?: string }): Promise<DraftGradeResponse> =>
    // Query param must be draftKind, not kind: /api/data/[kind] injects kind=draft-grade.
    request(`/api/data/draft-grade${buildQuery({ leagueId: args.leagueId, draftKind: args.kind, season: args.season })}`),

  getTradeIdeas: (args: { leagueId: string }): Promise<TradeIdeasResponse> =>
    request(`/api/data/trade-ideas${buildQuery({ leagueId: args.leagueId })}`),

  listSavedChartViews: (_args?: EmptyArgs): Promise<{ views: SavedChartView[] }> => request("/api/chart-views"),

  saveChartView: (args: SavedChartViewInput): Promise<{ view: SavedChartView }> =>
    request("/api/chart-views", { method: "POST", body: JSON.stringify(args) }),

  deleteChartView: (args: { id: string }): Promise<{ ok: true; deleted: boolean }> =>
    request(`/api/chart-views${buildQuery(args)}`, { method: "DELETE" }),

  getPfnTables: (args: { season?: number; week?: number } = {}): Promise<PfnTables> =>
    request(`/api/pfn-tables${buildQuery({ season: args.season, week: args.week })}`),

  getTeamWeekStats: (args: { season: number }): Promise<TeamWeekStats> =>
    request(`/api/pfn-tables${buildQuery({ "team-week-stats": 1, season: args.season })}`),

  getMatchupBoxScore: (args: {
    team: string;
    opponent: string;
    season: number;
    week: number;
  }): Promise<MatchupBoxScore> => request(`/api/box-score${buildQuery(args)}`),

  getPlayerNews: (args?: { dynasty?: boolean }): Promise<PlayerNews> =>
    request(`/api/player-news${args?.dynasty ? "?dynasty=1" : ""}`),

  getChatAvailability: async (_args?: EmptyArgs): Promise<{ available: boolean }> => {
    const token = await getAccessToken();
    const headers = new Headers({ "content-type": "application/json" });
    if (token) headers.set("authorization", `Bearer ${token}`);
    const res = await fetch("/api/chat", { method: "GET", headers, cache: "no-store" });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`API ${res.status} /api/chat: ${body.slice(0, 200)}`);
    }
    return (await res.json()) as { available: boolean };
  },

  listChats: (): Promise<{
    ok: true;
    chats: Array<{ id: string; title: string; updatedAt: string }>;
  }> => request(`/api/chat${buildQuery({ chats: 1 })}`, { cache: "no-store" }),

  getChat: (args: { id: string }): Promise<{
    ok: true;
    chat: {
      id: string;
      title: string;
      updatedAt: string;
      messages: Array<{ id: string; role: "user" | "assistant"; content: string; createdAt: string }>;
    };
  }> => request(`/api/chat${buildQuery({ id: args.id })}`, { cache: "no-store" }),

  deleteChat: async (args: { id: string }): Promise<{ ok: true; deleted: boolean }> => {
    const token = await getAccessToken();
    const headers = new Headers({ "content-type": "application/json" });
    if (token) headers.set("authorization", `Bearer ${token}`);
    const res = await fetch(`/api/chat${buildQuery({ id: args.id })}`, {
      method: "DELETE",
      headers,
      cache: "no-store",
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`API ${res.status} /api/chat: ${body.slice(0, 200)}`);
    }
    return (await res.json()) as { ok: true; deleted: boolean };
  },

  postChat: async (args: {
    message: string;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
    chatId?: string;
    /** Idempotency key for this composed message, stable across retries. */
    clientMessageId?: string;
    horizon?: "week" | "ros" | "dynasty" | null;
    /** League the user is viewing, so the model defaults team questions to it. */
    leagueId?: string | null;
    /** Aborts the wait (the Stop button, or the client-side timeout). */
    signal?: AbortSignal;
  }): Promise<{
    ok: true;
    reply: string;
    model: string;
    toolSteps: number;
    chatId: string;
    title: string;
  }> => {
    const token = await getAccessToken();
    const headers = new Headers({ "content-type": "application/json" });
    if (token) headers.set("authorization", `Bearer ${token}`);
    const res = await fetch("/api/chat", {
      method: "POST",
      headers,
      body: JSON.stringify({
        message: args.message,
        history: args.history ?? [],
        chatId: args.chatId,
        clientMessageId: args.clientMessageId,
        horizon: args.horizon ?? undefined,
        leagueId: args.leagueId ?? undefined,
      }),
      signal: args.signal,
    });
    const bodyText = await res.text().catch(() => "");
    let body: unknown = null;
    try {
      body = bodyText ? JSON.parse(bodyText) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const err = new Error(`API ${res.status} /api/chat: ${bodyText.slice(0, 200)}`) as Error & {
        status?: number;
        code?: string;
        serverMessage?: string;
      };
      err.status = res.status;
      if (body && typeof body === "object" && "code" in body && typeof (body as { code: unknown }).code === "string") {
        err.code = (body as { code: string }).code;
      }
      if (body && typeof body === "object" && "error" in body && typeof (body as { error: unknown }).error === "string") {
        err.serverMessage = (body as { error: string }).error;
      }
      throw err;
    }
    return body as {
      ok: true;
      reply: string;
      model: string;
      toolSteps: number;
      chatId: string;
      title: string;
    };
  },
};
