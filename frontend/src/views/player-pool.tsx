import { useEffect, useMemo, useState } from "react";
import { RangeBar, rangeDomain, type ProjectionRange } from "../components/range-bar";
import { MoveBar } from "../components/move-bar";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CardHero } from "../components/card-hero";
import { CrossToolBadge } from "../tool-links";
import { api } from "../api";
import type {
  Dashboard,
  League,
  MatchupSelection,
  NflTeamRecord,
  PlayerLink,
  PlayerSearchResult,
  PfnTable,
  PositionFilter,
  TeamCardSelection,
  TeamSituationalRow,
  TeamUsage,
} from "../dashboard-types";
import {
  DesignationBadge,
  SectionError,
  accessibleMatchupLabel,
  basePositionOrder,
  canonicalNflTeam,
  comparablePlayerName,
  formatProjectionPoints,
  isBoomBustPosition,
  matchupLabel,
  movementPercent,
  pfnNumber,
  pfnRankForRow,
  positionsForFilter,
  sleeperInjuryTag,
} from "../dashboard-shared";
import type { RankingHorizon, RankingPosition } from "../dashboard-url";
import { faabBidLabel, formatCompactCount, formatDecimal, formatPercent, formatPoints, formatWhole } from "../lib/format-number";
import { abbreviatedName, buildTeamDepthChart, depthChartPlayers, type DepthChartRow } from "../lib/team-depth-chart";
import {
  DepthChangeMark,
  SOS_POSITIONS,
  fantasySosRanksForTeam,
  MatchupTag,
  SegmentedControl,
  leagueRank,
  rankToneClassName,
  type SegmentOption,
  type StrengthOfScheduleEntryLike,
} from "../shared";
import { formatRecord } from "../league-team-card";
import { leaguePowerTeamForPlayer } from "../league-roster";
import { WindowVirtualList } from "../virtual-list";
import { assignTiers, groupByTier } from "../lib/tiers";
import { AssistantCard, AssistantFacts, AssistantSheet, AssistantTable } from "../components/assistant-card";
import { waiverAssistantAnswer } from "./waiver-assistant";
import { rankingAddsState } from "./ranking-adds";
import { effectiveRankingPosition, rankingPositionFilter } from "./position-filter-labels";
import { perGame, perGameRank } from "./team-per-game";
import { ListPagination } from "../components/state-blocks";
import { CloseGlyph, MoveTriangle } from "../components/glyphs";
import { ModalCard } from "../components/modal-card";

/** Compact rankings/waivers row height (matches former density=compact). */
export const RANKINGS_ROW_HEIGHT = 56;

function rosterBadgeForPlayer(
  playerId: string,
  rosterTeamByPlayer: ReadonlyMap<string, { teamName: string; isUser: boolean }>,
  powerTeamByPlayerId: ReadonlyMap<string, { rosterId: number; teamName: string; rank: number; record: { wins: number; losses: number; ties: number } }>,
  rosterIdByPlayerId: ReadonlyMap<string, number>,
): { rosterTeamName: string | null; rosterIsUser: boolean; rosterId: number | null; rosterLabel: string | null } {
  const assignment = rosterTeamByPlayer.get(playerId);
  const powerTeam = powerTeamByPlayerId.get(playerId);
  return {
    rosterTeamName: assignment?.teamName ?? null,
    rosterIsUser: assignment?.isUser ?? false,
    rosterId: powerTeam?.rosterId ?? rosterIdByPlayerId.get(playerId) ?? null,
    rosterLabel: powerTeam
      ? `Open ${powerTeam.teamName}, ${formatRecord(powerTeam.record)} record, rank ${powerTeam.rank}`
      : assignment
        ? `Open ${assignment.teamName}`
        : null,
  };
}

export function offensiveLineTone(rank: number | null): "" | " oline-strong" | " oline-weak" {
  if (rank === null || !Number.isInteger(rank) || rank < 1 || rank > 32) return "";
  if (rank <= 10) return " oline-strong";
  if (rank >= 23) return " oline-weak";
  return "";
}

export function offensiveLineRanksByTeam(table: PfnTable | null): Map<string, number> {
  const rows = table?.rows.flatMap((row) => {
    const team = canonicalNflTeam(row.team);
    return team ? [{ team, row }] : [];
  }) ?? [];
  const suppliedRanks = rows.map(({ row }) => row.rank);
  const hasCompleteRankOrder = rows.length === 32
    && suppliedRanks.every((rank) => Number.isInteger(rank) && rank >= 1 && rank <= 32)
    && new Set(suppliedRanks).size === 32;

  if (hasCompleteRankOrder) {
    return new Map(rows.map(({ team, row }) => [team, row.rank]));
  }

  // Some older PFN payloads put a grade-like value in `rank`. Recover the
  // published ordering from grade only when all 32 teams are present; a
  // partial or unmatched table stays neutral rather than implying a bad tier.
  const gradedRows = rows.flatMap(({ team, row }) => {
    const grade = pfnNumber(row, "grade");
    return grade === null ? [] : [{ team, grade }];
  });
  if (gradedRows.length !== 32 || new Set(gradedRows.map(({ team }) => team)).size !== 32) return new Map();

  gradedRows.sort((a, b) => b.grade - a.grade || a.team.localeCompare(b.team));
  return new Map(gradedRows.map(({ team }, index) => [team, index + 1]));
}

export function SeasonTeamPill({ team, lineRank, onOpen }: { team: string | null; lineRank: number | null; onOpen?: () => void }) {
  const teamLabel = team ?? "FA";
  const className = `matchup-reference-tag season-team-pill${offensiveLineTone(lineRank)}`;
  if (!team || !onOpen) return <span className={className}>{teamLabel}</span>;
  return (
    <button
      type="button"
      className={`${className} matchup-reference-button`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      aria-label={`View ${teamLabel} team data${lineRank === null ? "" : `, offensive line rank ${lineRank}`}`}
      aria-haspopup="dialog"
      title={lineRank === null ? `${teamLabel} team data` : `${teamLabel} offensive line rank #${lineRank}`}
    >
      <span className="matchup-reference-button-label">{teamLabel}</span>
    </button>
  );
}

const OUT_INJURY_CODES = new Set(["O", "IR", "PUP", "SUS", "NFI", "INA"]);

/** "Q" for a questionable or doubtful player, "Out" and the like in the negative tone. */
function DepthGridStatus({ status }: { status: string }) {
  const code = sleeperInjuryTag(status);
  const out = OUT_INJURY_CODES.has(code);
  return <span className={`depth-grid-status ${out ? "is-out" : "is-questionable"}`} title={status}>{out ? (code === "O" ? "Out" : code) : code}</span>;
}

export type TeamMatchupInfo =
  | { kind: "game"; week: number; opponent: string; isAway: boolean | null; tone: "soft" | "tough" | null; href: string; onOpen: () => void }
  | { kind: "bye"; week: number };

export function TeamDataModal({
  selection,
  offensiveLine,
  defense,
  offense,
  teamOverall,
  usage,
  record,
  situational,
  usageLeague = [],
  recordLeague = [],
  situationalLeague = [],
  depthChart = [],
  sosEntry,
  matchupInfo = null,
  loading,
  loadError,
  onRetry,
  onClose,
}: {
  selection: TeamCardSelection;
  offensiveLine: PfnTable | null;
  defense: PfnTable | null;
  offense: PfnTable | null;
  teamOverall: PfnTable | null;
  usage: TeamUsage | null;
  record: NflTeamRecord | null;
  situational: TeamSituationalRow | null;
  usageLeague?: readonly TeamUsage[];
  recordLeague?: readonly NflTeamRecord[];
  situationalLeague?: readonly TeamSituationalRow[];
  /** QB, RB, WR and TE three deep, when the depth chart is known. */
  depthChart?: readonly DepthChartRow[];
  sosEntry?: StrengthOfScheduleEntryLike;
  /** This week's game for the team: a link to its matchup card, or a bye. */
  matchupInfo?: TeamMatchupInfo | null;
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"overview" | "advanced">("overview");
  const teamCode = canonicalNflTeam(selection.team);
  const lineRow = offensiveLine?.rows.find((row) => canonicalNflTeam(row.team) === teamCode);
  const defenseRow = defense?.rows.find((row) => canonicalNflTeam(row.team) === teamCode);
  const offenseRow = offense?.rows.find((row) => canonicalNflTeam(row.team) === teamCode);
  const overallRow = teamOverall?.rows.find((row) => canonicalNflTeam(row.team) === teamCode);
  const lineRank = lineRow?.rank ?? null;
  const defenseRank = defenseRow?.rank ?? null;
  const offenseRank = offenseRow?.rank ?? null;
  const passBlockRank = pfnRankForRow(offensiveLine, lineRow, "pass_block");
  const runBlockRank = pfnRankForRow(offensiveLine, lineRow, "run_block");
  const overallRank = overallRow?.rank ?? null;
  const specialTeamsRank = pfnRankForRow(teamOverall, overallRow, "special_teams");
  const epaPerPlay = pfnNumber(offenseRow, "epa_per_play");
  const successPct = pfnNumber(offenseRow, "success_pct");
  const scorePct = pfnNumber(offenseRow, "score_pct");
  const explosivePct = pfnNumber(offenseRow, "expl_pct");
  const teamName =
    [lineRow?.team_name, defenseRow?.team_name, offenseRow?.team_name, overallRow?.team_name]
      .find((name) => typeof name === "string" && name.trim().length > 0) ?? selection.team;
  const pfnRecord = overallRow?.record;
  const recordLabel = typeof pfnRecord === "string" && /^\d+-\d+(?:-\d+)?$/.test(pfnRecord)
    ? pfnRecord
    : record ? `${record.wins}-${record.losses}${record.ties ? `-${record.ties}` : ""}` : "—";
  const sosRanks = fantasySosRanksForTeam(sosEntry, teamCode ?? selection.team);
  const winPct = (wins: number, losses: number, ties: number): number | null => {
    const games = wins + losses + ties;
    if (games <= 0) return null;
    return (wins + ties * 0.5) / games;
  };
  const parsedRecordPct = (value: unknown): number | null => {
    if (typeof value !== "string") return null;
    const match = /^(\d+)-(\d+)(?:-(\d+))?$/.exec(value);
    if (!match) return null;
    return winPct(Number(match[1]), Number(match[2]), match[3] ? Number(match[3]) : 0);
  };
  const usageRank = (read: (row: TeamUsage) => number, higherIsBetter = true) => (
    usage ? leagueRank(usageLeague.map(read), read(usage), higherIsBetter) : null
  );
  const analyticsRecordRank = record
    ? leagueRank(
      recordLeague.flatMap((row) => {
        const pct = winPct(row.wins, row.losses, row.ties);
        return pct === null ? [] : [pct];
      }),
      winPct(record.wins, record.losses, record.ties),
    )
    : null;
  const recordRank = analyticsRecordRank ?? leagueRank(
    (teamOverall?.rows ?? []).flatMap((row) => {
      const pct = parsedRecordPct(row.record);
      return pct === null ? [] : [pct];
    }),
    parsedRecordPct(pfnRecord),
  );
  const situationalRank = (key: "redZoneTdPct" | "thirdDownPct") => (
    situational ? leagueRank(situationalLeague.map((row) => row[key]), situational[key]) : null
  );
  const rankLabel = (rank: number | null, loadingValue: boolean) => (
    loadingValue ? <strong>…</strong> : <strong className={rankToneClassName(rank)}>{rank === null ? "—" : `#${rank}`}</strong>
  );
  const coloredStat = (text: string, rank: number | null) => (
    <strong className={rank === null ? undefined : rankToneClassName(rank)}>{text}</strong>
  );
  const missingNote = (missing: boolean, text: string) => (
    missing ? <span className="sr-only">{text}</span> : null
  );
  type PerGameStatus = "missing" | "no-games" | "ready";
  const perGameStat = (read: (row: TeamUsage) => number, higherIsBetter = true, digits = 1) => {
    if (!usage) return { text: "—", rank: null, status: "missing" as const };
    const total = read(usage);
    const rate = perGame(total, usage.games);
    if (rate === null) return { text: "—", rank: null, status: "no-games" as const };
    return {
      text: formatDecimal(rate, digits),
      rank: perGameRank(
        usageLeague.map((row) => ({ total: read(row), games: row.games })),
        total,
        usage.games,
        higherIsBetter,
      ),
      status: "ready" as const,
    };
  };
  const perGameNote = (status: PerGameStatus, detail: string) => {
    switch (status) {
      case "missing":
        return `nflverse unavailable. ${detail}`;
      case "no-games":
        return `No games played. ${detail}`;
      case "ready":
        return detail;
      default: {
        const unreachable: never = status;
        return unreachable;
      }
    }
  };
  const leagueTeams = Math.max(usageLeague.length, 2);
  const barShare = (rank: number | null) => (rank === null ? 0 : Math.max(4, Math.round(((leagueTeams - rank + 1) / leagueTeams) * 100)));
  const playsRank = usageRank((row) => row.playsPerGame);
  const pointsPerGame = perGameStat((row) => row.pointsScored);
  const totalYardsPerGame = perGameStat((row) => row.totalYards, true, 0);
  const passingYardsPerGame = perGameStat((row) => row.passingYards, true, 0);
  const rushingYardsPerGame = perGameStat((row) => row.rushingYards, true, 0);
  const touchdownsPerGame = perGameStat((row) => row.offensiveTouchdowns);
  const turnoversPerGame = perGameStat((row) => row.turnovers, false);

  return (
    <ModalCard onClose={onClose} labelledBy="team-card-title" backdropClassName="matchup-card-backdrop" className="matchup-data-card team-data-card">
          <div className="matchup-data-header matchup-data-header-minimal">
            <button type="button" onClick={onClose} aria-label="Close team data"><CloseGlyph /></button>
          </div>
          <h2 id="team-card-title" className="card-title">{teamName}</h2>
          <div className="card-chips">
            {recordLabel === "—" ? null : <span className="depth-chart-tag" title={recordRank === null ? undefined : `Record ranks #${recordRank} of ${leagueTeams}`}>{recordLabel}</span>}
            {overallRank === null ? null : <span className="depth-chart-tag">PFN overall #{overallRank}</span>}
            {matchupInfo?.kind === "game" ? (
              <CrossToolBadge
                link={{ href: matchupInfo.href, onOpen: matchupInfo.onOpen }}
                label={`Wk ${matchupInfo.week} ${matchupInfo.isAway ? "@" : "vs"} ${matchupInfo.opponent}`}
                ariaLabel={`Open ${teamName} ${matchupInfo.isAway ? "at" : "versus"} ${matchupInfo.opponent} matchup card${matchupInfo.tone === "soft" ? ", easy matchup" : matchupInfo.tone === "tough" ? ", tough matchup" : ""}`}
                className={matchupInfo.tone ? `sos-${matchupInfo.tone}` : ""}
              />
            ) : matchupInfo?.kind === "bye" ? <Badge variant="secondary" size="compact" className="status-badge">Bye · Wk {matchupInfo.week}</Badge> : null}
          </div>
          <CardHero
            ariaLabel={`${teamName} headline numbers`}
            items={[
              { label: "Points / G", value: pointsPerGame.text, sub: pointsPerGame.rank === null ? undefined : `#${pointsPerGame.rank} of ${leagueTeams}`, tone: pointsPerGame.rank !== null && pointsPerGame.rank <= 8 ? "good" : undefined },
              { label: "Total yds / G", value: totalYardsPerGame.text, sub: totalYardsPerGame.rank === null ? undefined : `#${totalYardsPerGame.rank} of ${leagueTeams}`, tone: totalYardsPerGame.rank !== null && totalYardsPerGame.rank <= 8 ? "good" : undefined },
              { label: "Plays / G", value: usage ? formatDecimal(usage.playsPerGame, 1) : "—", sub: playsRank === null ? undefined : `#${playsRank} of ${leagueTeams}`, tone: playsRank !== null && playsRank <= 8 ? "good" : undefined },
            ]}
          />

          <Tabs value={tab} onValueChange={(value) => setTab(value as "overview" | "advanced")} className="team-card-tabs">
            <TabsList aria-label="Team data">
              <TabsTrigger id="team-card-overview-tab" value="overview" aria-controls="team-card-overview-panel">Offense</TabsTrigger>
              <TabsTrigger id="team-card-advanced-tab" value="advanced" aria-controls="team-card-advanced-panel">Analytics</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === "overview" ? (
            <div id="team-card-overview-panel" role="tabpanel" aria-labelledby="team-card-overview-tab">
          {depthChart.length > 0 ? (
            <section className="team-card-stat-section" aria-label="Depth chart">
              <div className="card-section-head"><h3 className="card-section-title">Depth chart</h3><span className="card-caption">Week projection</span></div>
              <table className="depth-grid">
                <thead>
                  <tr><th scope="col"><span className="sr-only">Position</span></th><th scope="col">1st</th><th scope="col">2nd</th><th scope="col">3rd</th></tr>
                </thead>
                <tbody>
                  {depthChart.map((row) => (
                    <tr key={row.position}>
                      <th scope="row">{row.position}</th>
                      {row.cells.map((cell, slot) => (
                        <td key={slot}>
                          {cell ? (
                            <>
                              <span className="depth-grid-name">{abbreviatedName(cell.name)}{cell.change ? <DepthChangeMark change={cell.change} compact /> : null}</span>
                              <span className="depth-grid-meta">
                                <span>{formatPoints(cell.projection)}</span>
                                {cell.injuryStatus ? <DepthGridStatus status={cell.injuryStatus} /> : null}
                              </span>
                            </>
                          ) : null}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}

          <section className="team-card-stat-section" aria-label="How they score">
              <h3 className="card-section-title">How they score</h3>
              {[
                { label: "Pass yds / G", stat: passingYardsPerGame, note: "Passing yards per game" },
                { label: "Rush yds / G", stat: rushingYardsPerGame, note: "Rushing yards per game" },
                { label: "TD / G", stat: touchdownsPerGame, note: "Offensive touchdowns per game, pass catches and rushes" },
                { label: "Giveaways / G", stat: turnoversPerGame, note: "Turnovers per game, interceptions and fumbles lost" },
              ].map(({ label, stat, note }) => (
                <div className="stat-bar-row" key={label}>
                  <span>{label}<span className="sr-only">. {perGameNote(stat.status, note)}</span></span>
                  <span className="val">{stat.text}</span>
                  <span className={`rk${stat.rank !== null && stat.rank <= 8 ? " is-top" : ""}`}>{stat.rank === null ? "" : `#${stat.rank}`}</span>
                  <div className="stat-bar" aria-hidden="true"><i className={stat.rank !== null && stat.rank <= 8 ? "is-top" : undefined} style={{ width: `${barShare(stat.rank)}%` }} /></div>
                </div>
              ))}
              <div className="stat-bar-row">
                <span>Run / pass split{missingNote(!usage, "nflverse unavailable")}</span>
                <span className="val">{usage ? `${formatPercent(usage.runPct)} / ${formatPercent(usage.passPct)}` : "—"}</span>
                <span />
                {usage ? (
                  <div role="img" aria-label={`${formatPercent(usage.runPct)} run, ${formatPercent(usage.passPct)} pass`} className="team-card-split">
                    <i className="is-run" style={{ flex: Math.max(usage.runPct, 1) }} />
                    <i style={{ flex: Math.max(usage.passPct, 1) }} />
                  </div>
                ) : <span />}
              </div>
          </section>

            </div>
          ) : (
            <div id="team-card-advanced-panel" role="tabpanel" aria-labelledby="team-card-advanced-tab">
          <section className="team-card-stat-section" aria-label="PFN">
              <h4 className="team-card-section-heading">PFN</h4>
              <div className="team-card-metrics">
                <div>
                  <span>Overall</span>
                  {rankLabel(overallRank, loading)}
                </div>
                <div>
                  <span>Special teams</span>
                  {rankLabel(specialTeamsRank, loading)}
                </div>
                <div>
                  <span>O-line</span>
                  {rankLabel(lineRank, loading)}
                </div>
                <div>
                  <span>Pass block</span>
                  {rankLabel(passBlockRank, loading)}
                </div>
                <div>
                  <span>Run block</span>
                  {rankLabel(runBlockRank, loading)}
                </div>
                <div>
                  <span>Defense</span>
                  {rankLabel(defenseRank, loading)}
                </div>
                <div>
                  <span>Offense</span>
                  {rankLabel(offenseRank, loading)}
                </div>
                {SOS_POSITIONS.map((position) => {
                  const rank = sosRanks[position];
                  if (rank === null) return null;
                  return (
                    <div key={`${position}-sos`}>
                      <span>{position} SOS</span>
                      <strong className={rankToneClassName(rank)}>#{rank}</strong>
                    </div>
                  );
                })}
              </div>
          </section>

          <section className="team-card-stat-section" aria-label="Advanced">
              <h4 className="team-card-section-heading">Advanced</h4>
              <div className="team-card-metrics team-card-advanced-metrics">
                <div>
                  <span>Red-zone TD rate</span>
                  {coloredStat(situational ? formatPercent(situational.redZoneTdPct) : "—", situationalRank("redZoneTdPct"))}
                  {missingNote(!situational, "Source unavailable")}
                </div>
                <div>
                  <span>Third-down conversion</span>
                  {coloredStat(situational ? formatPercent(situational.thirdDownPct) : "—", situationalRank("thirdDownPct"))}
                  {missingNote(!situational, "Source unavailable")}
                </div>
                <div>
                  <span>EPA / play</span>
                  {coloredStat(epaPerPlay === null ? "—" : formatDecimal(epaPerPlay, 2, { sign: "exceptZero" }), pfnRankForRow(offense, offenseRow, "epa_per_play"))}
                </div>
                <div>
                  <span>Success rate</span>
                  {coloredStat(successPct === null ? "—" : formatPercent(successPct), pfnRankForRow(offense, offenseRow, "success_pct"))}
                </div>
                <div>
                  <span>Score rate</span>
                  {coloredStat(scorePct === null ? "—" : formatPercent(scorePct), pfnRankForRow(offense, offenseRow, "score_pct"))}
                </div>
                <div>
                  <span>Explosive play rate</span>
                  {coloredStat(explosivePct === null ? "—" : formatPercent(explosivePct), pfnRankForRow(offense, offenseRow, "expl_pct"))}
                </div>
              </div>
            </section>
            </div>
          )}
          {loadError ? <SectionError title="Team data didn’t load." onRetry={onRetry} compact /> : null}
    </ModalCard>
  );
}

export function ConnectedTeamCard({
  team,
  dashboard,
  leagueId,
  onOpenMatchup,
  matchupHref,
  onClose,
}: {
  team: string;
  dashboard: Dashboard;
  leagueId: string;
  /** Open this team's game for the week. The caller closes this card first. */
  onOpenMatchup?: (matchup: MatchupSelection) => void;
  /** Shareable URL for that game, so the badge works as a real link. */
  matchupHref?: (matchup: MatchupSelection) => string;
  onClose: () => void;
}) {
  const pfnTablesQuery = useQuery({
    queryKey: ["pfn-tables"],
    queryFn: () => api.getPfnTables({}),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const tables = pfnTablesQuery.data?.tables;
  const teamSituational = pfnTablesQuery.data?.teamSituational ?? null;
  const teamCode = canonicalNflTeam(team) ?? team;
  const situational = teamSituational?.rows.find((row) => (canonicalNflTeam(row.team) ?? row.team) === teamCode) ?? null;
  const depthChart = useMemo(() => buildTeamDepthChart({
    team,
    players: depthChartPlayers(dashboard.rankings.filter((row) => row.leagueId === leagueId), dashboard.seasonLongRankings),
    depth: dashboard.playerInsights?.depth ?? {},
    depthPrevious: dashboard.playerInsights?.depthPrevious ?? {},
    canonical: canonicalNflTeam,
  }), [dashboard.playerInsights, dashboard.rankings, dashboard.seasonLongRankings, leagueId, team]);
  const weekRow = dashboard.rankings.find((row) => row.leagueId === leagueId && (canonicalNflTeam(row.team) ?? row.team) === teamCode) ?? null;
  const matchupInfo = useMemo((): TeamMatchupInfo | null => {
    if (!weekRow) return null;
    if (weekRow.isBye) return { kind: "bye", week: dashboard.week };
    if (!weekRow.opponent) return null;
    // Easy means the opponent's defense ranks in the bottom third of the PFN table; tough, the top third.
    const defenseRows = tables?.defense?.rows ?? [];
    const opponentCode = canonicalNflTeam(weekRow.opponent) ?? weekRow.opponent;
    const defenseRank = defenseRows.find((row) => (canonicalNflTeam(row.team) ?? row.team) === opponentCode)?.rank ?? null;
    const tone = defenseRank === null || defenseRows.length < 3 ? null : defenseRank > (defenseRows.length * 2) / 3 ? "soft" : defenseRank <= defenseRows.length / 3 ? "tough" : null;
    const opponent = weekRow.opponent;
    const selection = { team, opponent, isAway: weekRow.isAway, gamePhase: weekRow.gamePhase };
    return {
      kind: "game",
      href: matchupHref?.(selection) ?? "#",
      week: dashboard.week,
      opponent,
      isAway: weekRow.isAway,
      tone,
      onOpen: () => onOpenMatchup?.(selection),
    };
  }, [dashboard.week, matchupHref, onOpenMatchup, tables?.defense?.rows, team, weekRow]);
  return (
    <TeamDataModal
      selection={{ team }}
      matchupInfo={onOpenMatchup ? matchupInfo : matchupInfo?.kind === "bye" ? matchupInfo : null}
      depthChart={depthChart}
      offensiveLine={tables?.["offensive-line"] ?? null}
      defense={tables?.defense ?? null}
      offense={tables?.offense ?? null}
      teamOverall={tables?.["team-overall"] ?? null}
      usage={dashboard.analytics.teamUsage.find((row) => (canonicalNflTeam(row.team) ?? row.team) === teamCode) ?? null}
      record={(dashboard.analytics.teamRecords ?? []).find((row) => (canonicalNflTeam(row.team) ?? row.team) === teamCode) ?? null}
      situational={situational}
      usageLeague={dashboard.analytics.teamUsage}
      recordLeague={dashboard.analytics.teamRecords ?? []}
      situationalLeague={teamSituational?.rows ?? []}
      sosEntry={dashboard.strengthOfSchedule.find((entry) => entry.leagueId === leagueId)}
      loading={pfnTablesQuery.isPending}
      loadError={pfnTablesQuery.isError}
      onRetry={() => { void pfnTablesQuery.refetch(); }}
      onClose={onClose}
    />
  );
}

function WaiverAssistant({ answer, week, onAsk }: { answer: NonNullable<ReturnType<typeof waiverAssistantAnswer>>; week: number; onAsk?: (question: string) => void }) {
  const [open, setOpen] = useState(false);
  const sentence = `${answer.label}: add ${answer.add.name}${answer.drop ? `, drop ${answer.drop.name}` : ""}${answer.bid ? `, bid ${answer.bid}` : ""}`;
  return (
    <>
      <AssistantCard eyebrow="Best move" onOpen={() => setOpen(true)} label={sentence}>
        <span className="assistant-card-answer">
          <strong>+ {answer.add.name} <span className="assistant-card-position">{answer.add.position}</span></strong>
          {answer.bid ? <span className="assistant-card-chance">{answer.bid}</span> : null}
        </span>
      </AssistantCard>
      <AssistantSheet
        open={open}
        onOpenChange={setOpen}
        title={`Why ${answer.add.name}`}
        description={`Week ${week}. The same grading the chat assistant uses.`}
        question={`Why should I add ${answer.add.name}${answer.drop ? ` and drop ${answer.drop.name}` : ""}?`}
        onAsk={(question) => onAsk?.(question)}
      >
        <AssistantTable title="Add and drop" columns={[answer.add.name, answer.drop?.name ?? "No drop"]} rows={answer.compare} />
        <AssistantFacts title="Behind the grade" facts={answer.facts} />
      </AssistantSheet>
    </>
  );
}

export function PlayerPool({ dashboard, league, availableOnly, rowCounts, onOpenMatchup, onOpenLeagueTeam, rankingPosition, rankingHorizon, rankingQuery, onRankingFiltersChange, linkedPlayerId, onOpenLinkedPlayer, onAsk }: { dashboard: Dashboard; league: League; availableOnly: boolean; rowCounts: Map<string, number>; onOpenMatchup?: (matchup: MatchupSelection) => void; onOpenLeagueTeam?: (rosterId: number) => void; rankingPosition: RankingPosition | null; rankingHorizon: RankingHorizon | null; rankingQuery: string | null; onRankingFiltersChange: (filters: { position: RankingPosition | null; horizon: RankingHorizon | null; query: string | null }) => void; onAsk?: (question: string) => void } & PlayerLink) {
  const [position, setPosition] = useState<PositionFilter>(rankingPosition ?? "QB");
  const [query, setQuery] = useState(rankingQuery ?? "");
  const [rankingMode, setRankingMode] = useState<RankingHorizon>(rankingHorizon ?? "week");
  const horizonOptions = league.seasonLongFormat.isDynasty ? ["week", "ros", "dynasty"] as const : ["week", "ros"] as const;
  const effectiveHorizon: RankingHorizon = (horizonOptions as readonly string[]).includes(rankingMode) ? rankingMode : "week";
  const [rowLimit, setRowLimit] = useState<{ key: string; count: number }>();
  const [selectedTeam, setSelectedTeam] = useState<TeamCardSelection | null>(null);
  const queryClient = useQueryClient();
  const isSeasonLong = effectiveHorizon === "ros" || effectiveHorizon === "dynasty";
  const pfnTablesQuery = useQuery({
    queryKey: ["pfn-tables"],
    queryFn: () => api.getPfnTables({}),
    enabled: isSeasonLong,
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const offensiveLine = pfnTablesQuery.data?.tables["offensive-line"] ?? null;
  const defense = pfnTablesQuery.data?.tables.defense ?? null;
  const offense = pfnTablesQuery.data?.tables.offense ?? null;
  const teamOverall = pfnTablesQuery.data?.tables["team-overall"] ?? null;
  const teamSituational = pfnTablesQuery.data?.teamSituational ?? null;
  const offensiveLineRankByTeam = useMemo(() => offensiveLineRanksByTeam(offensiveLine), [offensiveLine]);
  const teamSituationalByTeam = useMemo(() => new Map(
    (teamSituational?.rows ?? []).map((row) => [canonicalNflTeam(row.team) ?? row.team, row]),
  ), [teamSituational]);
  const teamUsageByTeam = useMemo(() => new Map(
    dashboard.analytics.teamUsage.map((usage) => [canonicalNflTeam(usage.team) ?? usage.team, usage]),
  ), [dashboard.analytics.teamUsage]);
  const teamRecordByTeam = useMemo(() => new Map(
    (dashboard.analytics.teamRecords ?? []).map((record) => [canonicalNflTeam(record.team) ?? record.team, record]),
  ), [dashboard.analytics.teamRecords]);
  const redraftFormatKey = `redraft-${league.seasonLongFormat.numQbs}qb-${league.seasonLongFormat.numTeams}t-${league.seasonLongFormat.ppr}ppr`;
  const seasonFormatKey = effectiveHorizon === "dynasty" ? league.seasonLongFormat.key : redraftFormatKey;
  const hasSearch = query.trim().length > 0;
  const leagueBasePositions = basePositionOrder.filter((item) => league.rankingPositions.includes(item));
  /** Single-row filter: base positions then ALL/FLEX/SUPER/Rook modifiers.
      Chips that do not apply stay in the row disabled instead of vanishing. */
  const { options: positionOptions, selectablePositions } = rankingPositionFilter({
    basePositions: leagueBasePositions,
    seasonLong: isSeasonLong,
    dynasty: effectiveHorizon === "dynasty",
    showSuper: league.showSuperFilter,
    searching: hasSearch,
  });
  const effectivePosition = effectiveRankingPosition(position, selectablePositions);
  const paginationKey = `${league.id}:${availableOnly}:${effectivePosition}:${effectiveHorizon}`;
  const visibleRowCount = rowLimit?.key === paginationKey ? rowLimit.count : rowCounts.get(paginationKey) ?? 120;
  const includedPositions = useMemo(() => positionsForFilter(effectivePosition), [effectivePosition]);
  const myRoster = new Set([...league.starters, ...league.bench].map((player) => player.playerId));
  const rosterTeamByPlayer = useMemo(
    () => new Map((league.rosterAssignments ?? []).map((assignment) => [assignment.playerId, assignment])),
    [league.rosterAssignments],
  );
  const rosterIdByPlayerId = useMemo(() => {
    const map = new Map<string, number>();
    for (const team of league.tradeTeams) {
      for (const player of team.players) map.set(player.playerId, team.rosterId);
    }
    return map;
  }, [league.tradeTeams]);
  const powerTeamByPlayerId = useMemo(() => {
    const rosterAssignments = league.rosterAssignments ?? [];
    const lookupLeague = {
      rosterAssignments,
      tradeTeams: league.tradeTeams,
      powerRankingsWeek: league.powerRankingsWeek,
    };
    const map = new Map<string, League["powerRankingsWeek"][number]>();
    for (const assignment of rosterAssignments) {
      const team = leaguePowerTeamForPlayer(lookupLeague, assignment.playerId);
      if (team) map.set(assignment.playerId, team);
    }
    return map;
  }, [league]);
  const leagueRankings = useMemo(() => dashboard.rankings.filter((row) => row.leagueId === league.id), [dashboard.rankings, league.id]);
  const selectedTeamDepthChart = useMemo(() => selectedTeam ? buildTeamDepthChart({
    team: selectedTeam.team,
    players: depthChartPlayers(leagueRankings, dashboard.seasonLongRankings),
    depth: dashboard.playerInsights?.depth ?? {},
    depthPrevious: dashboard.playerInsights?.depthPrevious ?? {},
    canonical: canonicalNflTeam,
  }) : [], [dashboard.playerInsights, dashboard.seasonLongRankings, leagueRankings, selectedTeam]);
  const leagueDefenses = useMemo(() => dashboard.defenses.filter((row) => row.leagueId === league.id), [dashboard.defenses, league.id]);
  const sosEntry = dashboard.strengthOfSchedule.find((entry) => entry.leagueId === league.id);

  useEffect(() => { setPosition(rankingPosition ?? "QB"); }, [rankingPosition]);
  useEffect(() => { setRankingMode(rankingHorizon ?? "week"); }, [rankingHorizon]);
  useEffect(() => { setQuery(rankingQuery ?? ""); }, [rankingQuery]);

  function publishRankingFilters(next: { position?: PositionFilter; horizon?: RankingHorizon; query?: string }) {
    const nextHorizon = next.horizon ?? effectiveHorizon;
    const nextQuery = next.query ?? query;
    // Clamp against the next horizon, so switching to season long from K or
    // DST never publishes a position that horizon disables, even briefly.
    const { selectablePositions: nextSelectablePositions } = rankingPositionFilter({
      basePositions: leagueBasePositions,
      seasonLong: nextHorizon === "ros" || nextHorizon === "dynasty",
      dynasty: nextHorizon === "dynasty",
      showSuper: league.showSuperFilter,
      searching: false,
    });
    const nextPosition = effectiveRankingPosition(next.position ?? effectivePosition, nextSelectablePositions);
    if (next.position !== undefined || next.horizon !== undefined) setPosition(nextPosition);
    if (next.horizon !== undefined) setRankingMode(next.horizon);
    if (next.query !== undefined) setQuery(next.query);
    onRankingFiltersChange({
      position: nextPosition === "QB" ? null : nextPosition,
      horizon: nextHorizon === "week" ? null : nextHorizon,
      query: nextQuery.trim() ? nextQuery : null,
    });
  }

  useEffect(() => {
    if (position === effectivePosition && rankingMode === effectiveHorizon) return;
    setPosition(effectivePosition);
    setRankingMode(effectiveHorizon);
    onRankingFiltersChange({
      position: effectivePosition === "QB" ? null : effectivePosition,
      horizon: effectiveHorizon === "week" ? null : effectiveHorizon,
      query: query.trim() ? query : null,
    });
  }, [effectiveHorizon, effectivePosition, onRankingFiltersChange, position, query, rankingMode]);

  const allPlayerDetails = useMemo<PlayerSearchResult[]>(() => {
    const rostered = new Set(league.rosteredPlayerIds);
    const seasonRows = dashboard.seasonLongRankings.filter((row) => row.formatKey === league.seasonLongFormat.key && row.position !== "PICK");
    const seasonById = new Map(seasonRows.map((row) => [row.playerId, row]));
    const seasonByName = new Map(seasonRows.map((row) => [comparablePlayerName(row.name), row]));
    const matchedSeasonIds = new Set<string>();
    const results: PlayerSearchResult[] = leagueRankings.map((row) => {
      const nameRow = seasonByName.get(comparablePlayerName(row.name));
      const seasonRow = seasonById.get(row.playerId) ?? (nameRow && nameRow.position === row.position && (nameRow.team ?? null) === (row.team ?? null) ? nameRow : undefined);
      if (seasonRow) matchedSeasonIds.add(seasonRow.playerId);
      return {
        key: `player-${row.playerId}`,
        playerId: row.playerId,
        name: row.name,
        team: row.team || seasonRow?.team || null,
        position: row.position,
        opponent: row.opponent,
        isAway: row.isAway,
        isBye: row.isBye,
        injuryStatus: row.injuryStatus,
        weeklyRank: row.leagueProjection === null && !(row.gamePhase === "final" && typeof row.actual === "number") ? null : league.rankingField === "ppr" ? row.pprRank : row.halfPprRank,
        weeklyProjection: row.gamePhase === "final" && typeof row.actual === "number" ? row.actual : league.rankingField === "ppr" ? row.ppr : row.halfPpr,
        gamePhase: row.gamePhase,
        actual: row.actual,
        projectionSource: row.projectionSource,
        projectionComponents: row.projectionComponents,
        seasonRank: seasonRow?.positionRank ?? null,
        seasonValue: seasonRow?.value ?? null,
        movement30Day: seasonRow ? movementPercent(seasonRow.value, seasonRow.trend30Day) : null,
        isRostered: rostered.has(row.playerId),
      };
    });

    seasonRows.forEach((row) => {
      if (matchedSeasonIds.has(row.playerId)) return;
      results.push({
        key: `season-${row.playerId}`,
        playerId: row.playerId,
        name: row.name,
        team: row.team,
        position: row.position,
        opponent: null,
        isAway: null,
        isBye: false,
        injuryStatus: null,
        weeklyRank: null,
        weeklyProjection: null,
        projectionComponents: null,
        seasonRank: row.positionRank,
        seasonValue: row.value,
        movement30Day: movementPercent(row.value, row.trend30Day),
        isRostered: rostered.has(row.playerId),
      });
    });

    leagueDefenses.forEach((row) => {
      results.push({
        key: `defense-${row.team}`,
        playerId: row.team,
        name: `${row.team} Defense`,
        team: row.team,
        position: "DEF",
        opponent: row.opponent,
        isAway: row.isAway,
        isBye: false,
        injuryStatus: null,
        weeklyRank: row.rank,
        weeklyProjection: row.displayProjection,
        projectionSource: row.projectionSource,
        seasonRank: null,
        seasonValue: null,
        movement30Day: null,
        isRostered: rostered.has(row.team),
        gamePhase: row.gamePhase,
        defenseComponents: row.components,
        projectionComponents: null,
      });
    });
    return results;
  }, [dashboard.seasonLongRankings, league.rankingField, league.rosteredPlayerIds, league.seasonLongFormat.key, leagueDefenses, leagueRankings]);

  const allPlayerDetailsById = useMemo(
    () => new Map(allPlayerDetails.map((player) => [player.playerId, player])),
    [allPlayerDetails],
  );
  const searchRows = useMemo<PlayerSearchResult[]>(() => {
    const needle = comparablePlayerName(query.trim());
    if (!needle) return [];
    return allPlayerDetails
      .filter((row) => (!availableOnly || !row.isRostered) && comparablePlayerName(row.name).includes(needle))
      .sort((a, b) => {
        const aName = comparablePlayerName(a.name);
        const bName = comparablePlayerName(b.name);
        const aPriority = aName === needle ? 0 : aName.startsWith(needle) ? 1 : 2;
        const bPriority = bName === needle ? 0 : bName.startsWith(needle) ? 1 : 2;
        return aPriority - bPriority
          || (a.weeklyRank ?? a.seasonRank ?? Number.MAX_SAFE_INTEGER) - (b.weeklyRank ?? b.seasonRank ?? Number.MAX_SAFE_INTEGER)
          || a.name.localeCompare(b.name);
      });
  }, [allPlayerDetails, availableOnly, query]);
  const weeklyContextByPlayerId = useMemo(
    () => new Map(leagueRankings.map((row) => [row.playerId, row])),
    [leagueRankings],
  );
  const rookiePlayerIds = useMemo(
    () => new Set(dashboard.seasonLongRankings.filter((row) => row.isRookie).map((row) => row.playerId)),
    [dashboard.seasonLongRankings],
  );
  const rows = useMemo(() => {
    const rostered = new Set(league.rosteredPlayerIds);
    // Desktop table: a weekly row also shows the player's 30-day season-value move.
    const seasonMoveById = new Map(dashboard.seasonLongRankings
      .filter((row) => row.formatKey === league.seasonLongFormat.key)
      .map((row) => [row.playerId, movementPercent(row.value, row.trend30Day)]));
    if (isSeasonLong) {
      return dashboard.seasonLongRankings
        .filter((row) => row.formatKey === seasonFormatKey && row.position !== "PICK" && includedPositions.includes(row.position))
        .filter((row) => effectivePosition !== "ROOKIES" || row.isRookie)
        .filter((row) => !availableOnly || !rostered.has(row.playerId))
        .map((row) => {
          const weeklyContext = weeklyContextByPlayerId.get(row.playerId);
          const team = row.team ?? weeklyContext?.team ?? null;
          return {
            key: row.playerId,
            rank: row.positionRank,
            sortRank: row.overallRank,
            name: row.name,
            meta: row.isRookie ? "Rookie" : "",
            teamContext: {
              team,
              opponent: weeklyContext?.opponent ?? null,
              isAway: weeklyContext?.isAway ?? null,
              isBye: weeklyContext?.isBye ?? false,
            },
            ...rosterBadgeForPlayer(row.playerId, rosterTeamByPlayer, powerTeamByPlayerId, rosterIdByPlayerId),
            projection: row.value,
            projectionLabel: effectiveHorizon === "dynasty" ? "Dynasty value" : "Redraft value",
            projectionSource: null,
            projectionRange: null as ProjectionRange | null,
            position: row.position,
            isRookie: row.isRookie,
            injuryStatus: weeklyContext?.injuryStatus ?? null,
            movement30Day: movementPercent(row.value, row.trend30Day),
          };
        })
        .sort((a, b) => effectivePosition === "ALL"
          ? (b.projection ?? -1) - (a.projection ?? -1) || a.sortRank - b.sortRank
          : effectivePosition === "QB" || effectivePosition === "RB" || effectivePosition === "WR" || effectivePosition === "TE"
            ? a.rank - b.rank
            : a.sortRank - b.sortRank);
    }
    if (effectivePosition === "DEF") {
      return leagueDefenses
        .filter((row) => !availableOnly || !rostered.has(row.team))
        .map((row) => {
          // Mirror skill-position #320 labeling: PTS only when a numeric
          // actual exists. Rank comes from the build's actual-aware DEF order.
          const showActual = row.gamePhase === "final" && typeof row.actualScore === "number";
          return {
            key: row.team,
            rank: row.rank,
            name: `${row.team} Defense`,
            meta: matchupLabel(row.opponent, row.isAway),
            teamContext: null,
            ...rosterBadgeForPlayer(row.team, rosterTeamByPlayer, powerTeamByPlayerId, rosterIdByPlayerId),
            projection: row.displayProjection,
            projectionLabel: showActual ? "PTS" : "PROJ",
            projectionSource: row.projectionSource,
            projectionRange: null as ProjectionRange | null,
            position: "DEF",
            isRookie: false,
            injuryStatus: null,
            movement30Day: null,
          };
        })
        .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER)
          || (b.projection ?? Number.NEGATIVE_INFINITY) - (a.projection ?? Number.NEGATIVE_INFINITY)
          || a.name.localeCompare(b.name));
    }
    return leagueRankings
      .filter((row) => includedPositions.includes(row.position))
      .filter((row) => !availableOnly || !rostered.has(row.playerId))
      .map((row) => {
        const projected = league.rankingField === "ppr" ? row.ppr : row.halfPpr;
        // Once a game is live or final, the row shows the points actually
        // scored (stamped onto the ranking row by the dashboard build)
        // instead of the pregame projection. Cross-position sorts use the
        // same value the build ranks on: the actual once the game is
        // final, the projection otherwise (live games keep the projection
        // so the order does not churn mid-game).
        const showActual = (row.gamePhase === "final" || row.gamePhase === "live") && typeof row.actual === "number";
        const sortValue = row.gamePhase === "final" && typeof row.actual === "number" ? row.actual : projected;
        return {
          key: row.playerId,
          rank: league.rankingField === "ppr" ? row.pprRank : row.halfPprRank,
          name: row.name,
          meta: `${row.position} · ${row.team}${row.opponent ? ` · ${matchupLabel(row.opponent, row.isAway)}` : ""}`,
          teamContext: null,
          ...rosterBadgeForPlayer(row.playerId, rosterTeamByPlayer, powerTeamByPlayerId, rosterIdByPlayerId),
          projection: showActual ? row.actual : projected,
          projectionLabel: showActual ? "PTS" : "PROJ",
          sortProjection: sortValue,
          projectionSource: row.projectionSource,
          // The book range describes the pregame projection only.
          projectionRange: showActual ? null : (row.projectionRange ?? null),
          position: row.position,
          isRookie: rookiePlayerIds.has(row.playerId),
          injuryStatus: row.injuryStatus,
          movement30Day: seasonMoveById.get(row.playerId) ?? null,
        };
      })
      .sort((a, b) => effectivePosition === "FLEX" || effectivePosition === "SUPER"
        ? (b.sortProjection ?? Number.NEGATIVE_INFINITY) - (a.sortProjection ?? Number.NEGATIVE_INFINITY) || a.rank - b.rank
        : a.rank - b.rank);
  }, [availableOnly, dashboard.seasonLongRankings, effectiveHorizon, effectivePosition, includedPositions, isSeasonLong, league.rankingField, league.rosteredPlayerIds, league.seasonLongFormat.key, leagueDefenses, leagueRankings, powerTeamByPlayerId, rookiePlayerIds, rosterTeamByPlayer, seasonFormatKey, weeklyContextByPlayerId]);
  const waiverAnswer = useMemo(
    () => (availableOnly
      ? waiverAssistantAnswer(
          league,
          dashboard.playerTrending,
          new Map(leagueRankings.map((row) => [row.playerId, row.injuryStatus])),
          includedPositions,
          effectivePosition === "ROOKIES" ? rookiePlayerIds : undefined,
        )
      : null),
    [availableOnly, dashboard.playerTrending, effectivePosition, includedPositions, league, leagueRankings, rookiePlayerIds],
  );
  const visibleRows = rows.slice(0, visibleRowCount);
  // Tiers come from the whole list, so paging in more rows never moves a tier line.
  const tierGroups = useMemo(() => {
    // Tiers use the value the list is ranked by (the projection, or the final score once a game is over), never a live game's points so far: a player mid-game would otherwise look like a cliff.
    const tiers = assignTiers(rows.map((row) => ("sortProjection" in row ? row.sortProjection : row.projection)));
    return groupByTier<(typeof visibleRows)[number]>(visibleRows, tiers);
  }, [rows, visibleRowCount]);
  // One scale for every range bar in the list, so bars compare across rows.
  const rangeMax = useMemo(() => rangeDomain(rows.map((row) => row.projectionRange)), [rows]);
  // Waivers: Sleeper adds in the last 24 hours, each bar scaled to the most-added player in the list.
  // A player outside the fetched trending list, or a failed trending
  // request, has an unknown count (null), never a confirmed zero.
  const addsById = dashboard.playerTrending ?? {};
  const addsFor = (row: (typeof rows)[number]): number | null => addsById[row.key]?.adds ?? null;
  // Suggested FAAB bids for the top graded adds (the chat assistant's grading, saved by the refresh).
  const bidById = useMemo(() => new Map((availableOnly ? league.waiverBids ?? [] : []).map((bid) => [bid.playerId, bid])), [availableOnly, league.waiverBids]);
  // Unknown counts take no part in the bar scale; they are not zeroes.
  const maxAdds = availableOnly ? Math.max(0, ...rows.map((row) => addsFor(row) ?? 0)) : 0;
  const rankingHorizonOptions: Array<SegmentOption<RankingHorizon>> = availableOnly
    ? league.seasonLongFormat.isDynasty
      ? [{ value: "week", label: `Week ${dashboard.week}` }, { value: "ros", label: "Season long" }, { value: "dynasty", label: "Dynasty" }]
      : [{ value: "week", label: `Week ${dashboard.week}` }, { value: "ros", label: "Season long" }]
    : league.seasonLongFormat.isDynasty
      ? [{ value: "week", label: "This week" }, { value: "ros", label: "Season long" }, { value: "dynasty", label: "Dynasty" }]
      : [{ value: "week", label: "This week" }, { value: "ros", label: "Season long" }];
  const prefetchPlayerPanels = (player: PlayerSearchResult) => {
    const position = isBoomBustPosition(player.position) ? player.position : null;
    if (position !== null) {
      void queryClient.prefetchQuery({
        queryKey: ["boom-bust-history", league.id, player.playerId, "season"],
        queryFn: () => api.getBoomBustHistory({ leagueId: league.id, playerId: player.playerId, position, view: "season" }),
        staleTime: 30 * 60 * 1000,
      });
    }
    if (player.position !== "PICK" && player.seasonValue !== null) {
      void queryClient.prefetchQuery({
        queryKey: ["fantasycalc-value-history", league.seasonLongFormat.key, [player.playerId]],
        queryFn: () => api.getValueHistory({ formatKey: league.seasonLongFormat.key, playerIds: [player.playerId] }),
        staleTime: 30 * 60 * 1000,
      });
    }
  };
  const selectSearchResult = (player: PlayerSearchResult) => {
    onOpenLinkedPlayer(player.playerId);
  };

  return (
    <section className="rankings-view">
      <div className="rankings-toolbar">
        <div className="rankings-search-row">
          <label className="search-field">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" /><path d="m20 20-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            <input
              type="search"
              aria-label="Search all players by name"
              value={query}
              onChange={(event) => publishRankingFilters({ query: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Escape") publishRankingFilters({ query: "" });
              }}
              name="player-search"
              placeholder="Search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            {hasSearch ? <button className="search-clear" type="button" onClick={() => publishRankingFilters({ query: "" })} aria-label="Clear player search"><CloseGlyph /></button> : null}
          </label>
          {!hasSearch ? (
            <Select
              className="rankings-horizon-select"
              aria-label={availableOnly ? "Waiver ranking horizon" : "Ranking horizon"}
              value={effectiveHorizon}
              onChange={(event) => publishRankingFilters({ horizon: event.target.value as RankingHorizon })}
            >
              {rankingHorizonOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </Select>
          ) : null}
        </div>
        <div className="position-filter-row" role="group" aria-label="Position filter">
          <SegmentedControl
            className="position-tabs"
            value={effectivePosition}
            onChange={(value) => publishRankingFilters({ position: value })}
            label="Positions"
            options={positionOptions}
          />
        </div>
      </div>

      {hasSearch ? (
        <>
          <div className="player-search-head" aria-hidden="true"><span>Player</span><span>Week</span><span>Value</span></div>
          <div className="player-search-list" aria-label="Matching players">
            <WindowVirtualList count={searchRows.length} estimateSize={RANKINGS_ROW_HEIGHT} getKey={(index) => searchRows[index]?.key ?? index}>
            {(index) => {
              const row = searchRows[index];
              if (!row) return null;
              const isMine = myRoster.has(row.playerId);
              const isSelected = linkedPlayerId === row.playerId;
              return (
              // The row is not itself a button: the matchup tag inside it is one, and a
              // button cannot hold another. The opener covers the row, like the rankings rows.
              <div
                className={`player-search-result${isMine ? " is-my-roster" : ""}${isSelected ? " is-player-selected" : ""}`}
                key={row.key}
              >
                <button
                  type="button"
                  className="player-search-open"
                  onPointerDown={() => prefetchPlayerPanels(row)}
                  onFocus={() => prefetchPlayerPanels(row)}
                  onClick={() => selectSearchResult(row)}
                  aria-label={`View ${row.name}, ${row.position === "DEF" ? "DST" : row.position}, ${accessibleMatchupLabel(row.team, row.opponent, row.isAway, row.isBye)}, ${row.weeklyProjection === null ? "no projection" : `${formatProjectionPoints(row.weeklyProjection, row.projectionSource)} ${row.gamePhase === "final" && typeof row.actual === "number" ? "points scored" : "projected points"}`}, ${row.seasonValue === null ? "no season value" : `${formatWhole(row.seasonValue)} season value`}${row.injuryStatus ? `, injury status ${row.injuryStatus}` : ""}${isMine ? ", on your team" : ""}${isSelected ? ", selected" : ""}`}
                />
                <span className="player-search-main">
                  <span className="player-search-name">
                    <strong>{row.name}</strong>
                    {isSelected ? <span className="player-selected-chip">Selected</span> : null}
                    {row.injuryStatus ? <DesignationBadge code={sleeperInjuryTag(row.injuryStatus)} label={`Injury status: ${row.injuryStatus}`} title={row.injuryStatus} tone="warning" /> : null}
                  </span>
                  <span className="player-search-meta"><span>{row.position}</span><MatchupTag team={row.team} opponent={row.opponent} isAway={row.isAway} isBye={row.isBye} position={row.position} entry={sosEntry} onClick={row.team && row.opponent && onOpenMatchup ? () => onOpenMatchup({ team: row.team ?? "", opponent: row.opponent ?? "", isAway: row.isAway, gamePhase: row.gamePhase ?? null }) : undefined} /></span>
                </span>
                <span className="player-search-value"><strong>{formatProjectionPoints(row.weeklyProjection, row.projectionSource)}</strong><small>{row.weeklyProjection === null ? "No projection" : row.weeklyRank === null ? "—" : `#${row.weeklyRank}`}</small></span>
                <span className="player-search-value"><strong>{row.seasonValue === null ? "—" : formatWhole(row.seasonValue)}</strong><small>{row.seasonRank === null ? "—" : `#${row.seasonRank}`}</small></span>
              </div>
              );
            }}
            </WindowVirtualList>
          </div>
          {searchRows.length === 0 ? <div className="empty-inline">No player names match “{query.trim()}”.</div> : null}
        </>
      ) : (
        <>
          {availableOnly && waiverAnswer ? <WaiverAssistant answer={waiverAnswer} week={dashboard.week} onAsk={onAsk} /> : null}
          <SegmentedControl
            className="compact-control rankings-horizon-tabs"
            value={effectiveHorizon}
            onChange={(value) => publishRankingFilters({ horizon: value })}
            label={availableOnly ? "Waiver ranking horizon" : "Ranking horizon"}
            options={rankingHorizonOptions}
          />
          <div className={`ranking-list${isSeasonLong ? " is-season-long" : ""}`}>
            <div className="ranking-table-head" aria-hidden="true">
              <span>Player</span>
              <span>{isSeasonLong ? "" : "Books range"}</span>
              <span>30-day move</span>
              <span>{isSeasonLong ? (effectiveHorizon === "dynasty" ? "Dynasty value" : "Redraft value") : "Proj"}</span>
            </div>
            {tierGroups.map((group) => (
            <section key={group.tier} className="ranking-tier" aria-labelledby={`ranking-tier-${group.tier}`}>
            <h3 id={`ranking-tier-${group.tier}`} className="ranking-tier-head">Tier {group.tier}</h3>
            <WindowVirtualList count={group.items.length} estimateSize={RANKINGS_ROW_HEIGHT} getKey={(index) => group.items[index]?.key ?? index}>
            {(index) => {
              const row = group.items[index];
              if (!row) return null;
              const isMine = !availableOnly && myRoster.has(row.key);
              const detail = allPlayerDetailsById.get(row.key) ?? null;
              const isSelected = linkedPlayerId === row.key;
              const accessibleMatchup = isSeasonLong
                ? [
                    row.teamContext?.team ?? "Free agent",
                    row.teamContext?.opponent ? `${row.teamContext.isAway ? "at" : "versus"} ${row.teamContext.opponent}` : row.teamContext?.isBye ? "bye week" : null,
                    row.meta || null,
                  ].filter((value): value is string => Boolean(value)).join(", ")
                : detail
                  ? accessibleMatchupLabel(detail.team, detail.opponent, detail.isAway, detail.isBye)
                  : "no projection";
              const accessibleValue = isSeasonLong
                ? `${formatWhole(row.projection ?? 0)} ${row.projectionLabel}`
                : row.projectionLabel === "PTS"
                  ? `${formatProjectionPoints(row.projection, row.projectionSource)} points scored`
                  : `${formatProjectionPoints(row.projection, row.projectionSource)} projected points${row.projectionRange ? `, books ${formatDecimal(row.projectionRange.low, 1)} to ${formatDecimal(row.projectionRange.high, 1)}` : ""}`;
              const rosteredBy = row.rosterTeamName && row.rosterId === null ? `, rostered by ${row.rosterTeamName}` : "";
              const rowAddsState = rankingAddsState(availableOnly ? addsFor(row) : null);
              const rowAccessibleLabel = `View ${row.name}, ${accessibleMatchup}, ${accessibleValue}${row.isRookie && !accessibleMatchup.includes("Rookie") ? ", Rookie" : ""}${row.injuryStatus ? `, injury status ${row.injuryStatus}` : ""}${rosteredBy}${isSelected ? ", selected" : ""}`;
              const rosterId = row.rosterId;
              const content = (
                <>
                  <span className="ranking-player">
                    <span className="ranking-name-line">
                      <strong>{row.name}</strong>
                      {isSelected ? <span className="player-selected-chip">Selected</span> : null}
                      {row.isRookie ? <DesignationBadge code="R" label="Rookie" title="Rookie" /> : null}
                      {row.injuryStatus ? <DesignationBadge code={sleeperInjuryTag(row.injuryStatus)} label={`Injury status: ${row.injuryStatus}`} title={row.injuryStatus} tone="warning" /> : null}
                    </span>
                    <span className="ranking-meta-line">
                      {isSeasonLong ? (
                        <SeasonTeamPill
                          team={row.teamContext?.team ?? null}
                          lineRank={row.teamContext?.team ? offensiveLineRankByTeam.get(canonicalNflTeam(row.teamContext.team) ?? row.teamContext.team) ?? null : null}
                          onOpen={row.teamContext?.team ? () => setSelectedTeam({
                            team: row.teamContext?.team ?? "",
                          }) : undefined}
                        />
                      ) : (
                        <span className="ranking-football-meta matchup-meta-group">
                          <MatchupTag team={detail?.team ?? null} opponent={detail?.opponent ?? null} isAway={detail?.isAway} isBye={detail?.isBye} position={row.position} entry={sosEntry} onClick={detail?.team && detail.opponent && onOpenMatchup ? (event) => { event.stopPropagation(); onOpenMatchup({ team: detail.team ?? "", opponent: detail.opponent ?? "", isAway: detail.isAway, gamePhase: detail.gamePhase ?? null }); } : undefined} />
                        </span>
                      )}
                      {row.rosterTeamName ? (
                        rosterId !== null && row.rosterLabel && onOpenLeagueTeam ? (
                          <button
                            type="button"
                            className="roster-owner-button"
                            aria-label={row.rosterLabel}
                            aria-haspopup="dialog"
                            title={row.rosterIsUser ? "Your roster" : `Rostered by ${row.rosterTeamName}`}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpenLeagueTeam(rosterId);
                            }}
                          >
                            <span className={`roster-owner-tag${row.rosterIsUser ? " is-user" : ""}`}>{row.rosterTeamName}</span>
                          </button>
                        ) : (
                          <span className={`roster-owner-tag${row.rosterIsUser ? " is-user" : ""}`} title={row.rosterIsUser ? "Your roster" : `Rostered by ${row.rosterTeamName}`}>
                            {row.rosterTeamName}
                          </span>
                        )
                      ) : null}
                      {bidById.has(row.key) ? <span className="ranking-bid" title={`Suggested FAAB bid · ${bidById.get(row.key)!.label}`}>{faabBidLabel(bidById.get(row.key)!)}</span> : null}
                      {availableOnly && rowAddsState.kind === "positive" && maxAdds > 0 ? (
                        <span className="ranking-adds" title="Sleeper adds, last 24 hours">
                          <span className="ranking-adds-track"><i style={{ width: `${Math.max(8, (rowAddsState.adds / maxAdds) * 100)}%` }} /></span>
                          +{formatCompactCount(rowAddsState.adds)} adds
                        </span>
                      ) : availableOnly && rowAddsState.kind !== "positive" ? (
                        <span className="ranking-adds ranking-adds-empty" title={rowAddsState.title}>{rowAddsState.label}</span>
                      ) : null}
                    </span>
                  </span>
                  {/* Desktop table only (hidden on phones): the book range with its numbers, and the 30-day value move. */}
                  <span className="ranking-wide-cell ranking-range-cell" aria-hidden="true">
                    {row.projectionRange ? (
                      <>
                        <RangeBar className="is-wide" range={row.projectionRange} value={row.projection} domain={rangeMax} />
                        <small>{formatDecimal(row.projectionRange.low, 1)}–{formatDecimal(row.projectionRange.high, 1)}</small>
                      </>
                    ) : null}
                  </span>
                  <span className="ranking-wide-cell ranking-move-cell" aria-hidden="true">
                    {row.movement30Day !== null && !Number.isNaN(row.movement30Day) && row.movement30Day !== 0 ? (
                      <span className={row.movement30Day > 0 ? "is-up" : "is-down"}><MoveTriangle direction={row.movement30Day > 0 ? "up" : "down"} />{Number.isFinite(row.movement30Day) ? formatPercent(Math.abs(row.movement30Day)) : ""}</span>
                    ) : null}
                  </span>
                  <span className="ranking-proj"><strong>{isSeasonLong ? formatWhole(row.projection ?? 0) : formatProjectionPoints(row.projection, row.projectionSource)}</strong>{!isSeasonLong && row.projection === null ? <span>No projection</span> : row.projectionRange ? <><RangeBar className="is-end is-phone-only" range={row.projectionRange} value={row.projection} domain={rangeMax} /><span className="is-desktop-only">{row.projectionLabel}</span></> : isSeasonLong ? <MoveBar movePercent={row.movement30Day} className="is-end" /> : <span>{row.projectionLabel}</span>}</span>
                </>
              );
              const openPlayer = () => {
                if (!detail) return;
                onOpenLinkedPlayer(detail.playerId);
              };
              return (
                <div
                  className={`ranking-row ranking-row-button${isMine ? " is-my-roster" : ""}${isSelected ? " is-player-selected" : ""}`}
                  key={row.key}
                >
                  <button
                    type="button"
                    className="ranking-row-open"
                    aria-label={rowAccessibleLabel}
                    onPointerDown={() => detail && prefetchPlayerPanels(detail)}
                    onFocus={() => detail && prefetchPlayerPanels(detail)}
                    onClick={openPlayer}
                  />
                  {content}
                </div>
              );
            }}
            </WindowVirtualList>
            </section>
            ))}
            {rows.length > 0 && visibleRowCount < rows.length ? (
              <ListPagination shown={visibleRowCount} total={rows.length} step={120} onMore={() => {
                const count = visibleRowCount + 120;
                rowCounts.set(paginationKey, count);
                setRowLimit({ key: paginationKey, count });
              }} />
            ) : null}
          </div>
          {rows.length === 0 ? (
            <div className="empty-inline empty-stack">
              {!isSeasonLong && leagueRankings.length === 0 ? (
                <>
                  <strong>{`Week ${dashboard.week} rankings are not in yet`}</strong>
                  <Button
                    type="button"
                    className="mt-1.5"
                    onClick={() => publishRankingFilters({ horizon: "ros" })}
                  >
                    Show season ranks
                  </Button>
                </>
              ) : (
                <>
                  <strong>{isSeasonLong && !availableOnly ? "No rankings for this format." : availableOnly ? "No available players match this filter." : "No rankings match this filter."}</strong>
                  <span>{isSeasonLong && !availableOnly ? "Choose another league or try Current week." : "Choose another position or league."}</span>
                </>
              )}
            </div>
          ) : null}
        </>
      )}

      {selectedTeam ? (
        <TeamDataModal
          selection={selectedTeam}
          depthChart={selectedTeamDepthChart}
          offensiveLine={offensiveLine}
          defense={defense}
          offense={offense}
          teamOverall={teamOverall}
          usage={teamUsageByTeam.get(canonicalNflTeam(selectedTeam.team) ?? selectedTeam.team) ?? null}
          record={teamRecordByTeam.get(canonicalNflTeam(selectedTeam.team) ?? selectedTeam.team) ?? null}
          situational={teamSituationalByTeam.get(canonicalNflTeam(selectedTeam.team) ?? selectedTeam.team) ?? null}
          usageLeague={dashboard.analytics.teamUsage}
          recordLeague={dashboard.analytics.teamRecords ?? []}
          situationalLeague={teamSituational?.rows ?? []}
          sosEntry={sosEntry}
          loading={pfnTablesQuery.isPending}
          loadError={pfnTablesQuery.isError}
          onRetry={() => { void pfnTablesQuery.refetch(); }}
          onClose={() => setSelectedTeam(null)}
        />
      ) : null}
    </section>
  );
}
