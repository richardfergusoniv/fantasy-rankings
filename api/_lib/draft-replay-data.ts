import type { Dashboard } from "./dashboard-schemas.js";
import type { GradedPick } from "./draft-grade.js";
import { availableAlternatives } from "./draft-strategy.js";
import type { ReplayWeek } from "./draft-replay.js";
import { scoreActualPlayerStats } from "./fantasy-scoring.js";
import { defaultFetchWeek, type SleeperMatchupRow } from "./league-schedule.js";
import { projectedPlayerPoints } from "./projected-standings.js";
import { PROTECTED_MEMORY_WEEKS, PROTECTED_MIN_GAMES, PROTECTED_TIER, reviewCurrentWeek } from "./season-review.js";
import { loadSleeperPlayerWeeklySeason, sleeperActualStats, withDeadline } from "./sleeper.js";
import { loadWeekProjections } from "./sleeper-week-projections.js";
import { readNflState } from "./user-leagues.js";

type League = Dashboard["leagues"][number];
export type DraftReplaySettings = { start_week?: number };

export function matchupScores(rows: SleeperMatchupRow[], rosterId: number) {
  const mine = rows.find((row) => row.roster_id === rosterId);
  if (mine?.matchup_id == null) return null;
  const others = rows.filter((row) => row.matchup_id === mine.matchup_id && row.roster_id !== rosterId);
  if (others.length !== 1 || !rows.some((row) => (row.custom_points ?? row.points ?? 0) !== 0)) return null;
  const actual = mine.custom_points ?? mine.points;
  const opponent = others[0]!.custom_points ?? others[0]!.points;
  if (actual == null || opponent == null || !Number.isFinite(actual) || !Number.isFinite(opponent)) return null;
  return { actual, opponent };
}

/** Rescore unrostered players only. Team defense has its own scoring rules. */
export function replayPoints(pick: GradedPick, stats: Record<string, number>, league: Pick<League, "scoringSettings" | "rankingField">) {
  if (pick.position === "DEF" || !league.scoringSettings) return projectedPlayerPoints(pick, { stats }, league);
  const actual = scoreActualPlayerStats(pick.position, stats, league.scoringSettings);
  if (actual === null) throw new Error("Incomplete scoring stats for a drafted player");
  return actual;
}

export async function loadDraftReplayWeeks(args: {
  league: League;
  picks: readonly GradedPick[];
  rosterId: number;
  teams: number;
  season: number;
  settings: DraftReplaySettings;
  byeWeeks?: Dashboard["byeWeeks"];
}): Promise<ReplayWeek[]> {
  const { league, picks, rosterId, teams, season } = args;
  const current = await withDeadline(readNflState(), 5_000);
  const through = season < current.season ? 18 : Math.min(18, reviewCurrentWeek(current) - 1);
  if (season > current.season) return [];
  const start = Math.max(1, args.settings.start_week ?? 1);
  const available = availableAlternatives(picks, rosterId, teams);
  const relevant = new Map(picks.filter((pick) => pick.rosterId === rosterId)
    .flatMap((pick) => [pick, ...available(pick)]).map((pick) => [pick.playerId, pick]));
  const deadlineAt = Date.now() + 23_000;
  const budget = () => Math.max(1, deadlineAt - Date.now());
  const loaded = await Promise.all(Array.from({ length: Math.max(0, through - start + 1) }, async (_, i) => {
    const week = i + start;
    const rows = await withDeadline(defaultFetchWeek(league.id, week), budget());
    const matchup = matchupScores(rows, rosterId);
    if (!matchup) return null;
    const projections = await withDeadline(loadWeekProjections(season, week, { final: true }), budget());
    if (!projections.players.size) throw new Error("Missing weekly projections");
    const points = new Map<string, number>();
    // The weekly matchup feed has exact league-scored points for all players rostered that week.
    for (const row of rows) {
      for (const [id, value] of Object.entries(row.players_points ?? {})) {
        if (Number.isFinite(value)) points.set(id, value);
      }
    }
    return { week, matchup, projections, points };
  }));
  const weeks = loaded.filter((entry) => entry !== null);
  const missing = [...relevant].filter(([id]) => weeks.some(({ points }) => !points.has(id)));
  const stats = new Map<string, Map<number, Record<string, number>>>();
  for (let i = 0; i < missing.length; i += 12) {
    await Promise.all(missing.slice(i, i + 12).map(async ([id]) => {
      const rows = await withDeadline(loadSleeperPlayerWeeklySeason(id, season, { currentSeason: current.season }), budget());
      stats.set(id, new Map(rows.flatMap((row) => typeof row.week === "number" ? [[row.week, sleeperActualStats(row)]] : [])));
    }));
  }
  const history = new Map<string, { total: number; games: number }>();
  const lastProtected = new Map<string, number>();
  const drafted = new Map(picks.map((pick) => [pick.playerId, pick.position]));
  return weeks.map(({ week, matchup, projections, points }) => {
    const players: ReplayWeek["players"] = new Map();
    const inactive = new Set<string>();
    for (const [id, pick] of relevant) {
      const line = stats.get(id)?.get(week);
      // An explicit projection of zero or a missing forecast is inconclusive. Only
      // mark a bye if the current season's schedule confirms it and there is no forecast.
      const forecast = projectedPlayerPoints(pick, projections.players.get(id), league);
      if (forecast <= 0 && season === current.season && pick.team && args.byeWeeks?.[pick.team] === week) inactive.add(id);
      const actual = points.get(id) ?? (line ? replayPoints(pick, line, league) : 0);
      points.set(id, actual);
      players.set(id, { playerId: id, name: pick.name ?? id, position: pick.position, projected: forecast > 0 ? forecast : null, points: actual });
    }
    for (const [position, count] of Object.entries(PROTECTED_TIER)) {
      const forecasts = [...projections.players].flatMap(([id, entry]) => {
        if (drafted.get(id) !== position) return [];
        const points = projectedPlayerPoints({ position }, entry, league);
        return points > 0 ? [{ id, points }] : [];
      });
      const established = [...history].flatMap(([id, row]) => drafted.get(id) === position && row.games >= PROTECTED_MIN_GAMES
        ? [{ id, points: row.total / row.games }] : []);
      for (const ranking of [forecasts, established]) {
        ranking.sort((a, b) => b.points - a.points).slice(0, count).forEach(({ id }) => lastProtected.set(id, week));
      }
    }
    const protectedIds = new Set([...lastProtected].filter(([, recent]) => week - recent <= PROTECTED_MEMORY_WEEKS).map(([id]) => id));
    for (const [id, value] of points) {
      if (value === 0) continue;
      const prior = history.get(id) ?? { total: 0, games: 0 };
      history.set(id, { total: prior.total + value, games: prior.games + 1 });
    }
    return { week, ...matchup, players, protectedIds, inactive };
  });
}
