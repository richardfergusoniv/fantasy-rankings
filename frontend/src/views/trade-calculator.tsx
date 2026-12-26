import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TradeValueSpark } from "./trade-value-spark";
import { valueSinceTrade } from "../lib/value-since-trade";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogCloseButton, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select";
import { CardHero } from "../components/card-hero";
import { api } from "../api";
import { powerRankingsAfterTrade, type PowerRankingRow, type PowerShiftRow } from "../lib/trade-power";
import type {
  Dashboard,
  HistoricalTrade,
  HistoricalTradeTeam,
  League,
  TradeAsset,
  TradeTeam,
  ValueHistorySeries,
} from "../dashboard-types";
import type { TradeMode } from "../dashboard-url";
import {
  SectionError,
  DesignationBadge,
  comparablePlayerName,
  clearTradePlayerRemoveUndoToast,
  showTradePlayerRemoveUndoToast,
  showUndoToast,
  signOutForPersonalData,
  sleeperInjuryTag,
  tradeTotal,
  waiverAdjustments,
} from "../dashboard-shared";
import {
  buildLeagueRosterRows,
  compactAssetName,
  formatTeamRecord,
  resolveHistoricalPickAsset,
  resolveValueHistoryPlayerId,
  rosterPositionLabel,
  type LeagueRosterRow,
  type TeamRecord,
} from "../league-trade";
import { AggregateTradeHistory } from "../player-charts";
import { SegmentedControl } from "../shared";
import { redraftTwinFormat } from "../../../api/_lib/season-long-format";
import { clearTradeSide, removeTradePlayer, restoreTradePlayer } from "../undo";
import { formatWhole } from "../lib/format-number";
import { ChevronGlyph, CloseGlyph, MoveTriangle } from "../components/glyphs";
import { EmptyState } from "../components/state-blocks";
import { TradeAssistant } from "./trade-assistant";
import { adjustedReceivedTotals } from "../lib/trade-adjustment";
import { personalQueryKey, useViewerIdentity, viewerQueryScope } from "../viewer-scope";
import {
  openingTradeDraft,
  pruneTradeDraft,
  readTradeDraft,
  sessionTradeDraftStorage,
  tradeDraftStorageKey,
  tradeReadinessHint,
  writeTradeDraft,
  type TradeDraft,
} from "../trade-draft";
import type { TradeIdea } from "../../../api/_lib/trade-ideas";

export function TradeAssetRow({ asset, onRemove, onOpenPlayer }: { asset: TradeAsset; onRemove: () => void; onOpenPlayer: (playerId: string) => void }) {
  return (
    <div className="trade-asset-block">
      <div className="trade-asset-row">
        <div className="trade-asset-main">
          <div className="trade-asset-name">
            {asset.position === "PICK" ? <strong>{asset.name}</strong> : <button type="button" className="trade-asset-open" onClick={() => onOpenPlayer(asset.playerId)} aria-label={`View ${asset.name} details and news`}><strong>{asset.name}</strong></button>}
            <span className={`asset-position${asset.position === "PICK" ? " pick" : ""}`}>{asset.position === "PICK" ? "PICK" : asset.position}</span>
          </div>
          <span>{asset.position === "PICK" ? "Dynasty draft pick" : asset.team ?? "Free agent"}</span>
        </div>
        <div className="trade-asset-value"><strong>{formatWhole(asset.value)}</strong></div>
        <button className="remove-asset" onClick={onRemove} aria-label={`Remove ${asset.name}`} title={`Remove ${asset.name}`}><CloseGlyph /></button>
      </div>
    </div>
  );
}

export function TradeSide({ title, assets, availableAssets, onAdd, onRemove, onClear, onOpenPlayer }: { title: string; assets: TradeAsset[]; availableAssets: TradeAsset[]; onAdd: (id: string) => void; onRemove: (id: string) => void; onClear: () => void; onOpenPlayer: (playerId: string) => void }) {
  const [query, setQuery] = useState("");
  const needle = comparablePlayerName(query.trim());
  const matches = availableAssets
    .filter((asset) => needle && comparablePlayerName(asset.name).includes(needle))
    .sort((a, b) => {
      const aName = comparablePlayerName(a.name);
      const bName = comparablePlayerName(b.name);
      const aPriority = aName === needle ? 0 : aName.startsWith(needle) ? 1 : 2;
      const bPriority = bName === needle ? 0 : bName.startsWith(needle) ? 1 : 2;
      return aPriority - bPriority || a.name.localeCompare(b.name);
    })
    .slice(0, 10);
  const searchId = `trade-${title.toLowerCase().replace(/\s+/g, "-")}`;
  const chooseAsset = (asset: TradeAsset) => {
    onAdd(asset.playerId);
    setQuery("");
  };

  return (
    <section className="trade-side" aria-label={title}>
      <div className="trade-side-heading">
        <div><h2>{title}</h2></div>
        {assets.length ? <button onClick={onClear}>Clear</button> : null}
      </div>
      <div className="trade-side-list">
        <div className="trade-side-search-wrap">
          <label className="sr-only" htmlFor={searchId}>Search assets to add to {title.toLowerCase()}</label>
          <div className="search-field trade-side-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" /><path d="m20 20-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            <input
              id={searchId}
              type="search"
              aria-label={`Search players or draft picks to add to ${title.toLowerCase()}`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  const firstMatch = matches[0];
                  if (firstMatch) { event.preventDefault(); chooseAsset(firstMatch); }
                } else if (event.key === "Escape") {
                  setQuery("");
                }
              }}
              name="trade-asset-search"
              placeholder="Search players or picks…"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            {query ? <button className="search-clear" type="button" onClick={() => setQuery("")} aria-label={`Clear ${title.toLowerCase()} asset search`}><CloseGlyph /></button> : null}
          </div>
          {needle ? (
            <div className="trade-side-search-results inline-search-results" role="region" aria-label={`Assets available for ${title.toLowerCase()}`} aria-live="polite">
              <span className="sr-only">{matches.length} {matches.length === 1 ? "result" : "results"} found.</span>
              {matches.map((asset) => (
                <button type="button" key={asset.playerId} onClick={() => chooseAsset(asset)}>
                  <span><strong>{asset.name}</strong><small>{asset.position} · {asset.team ?? "Draft pick"}</small></span>
                  <b>{formatWhole(asset.value)}</b>
                </button>
              ))}
              {matches.length === 0 ? <EmptyState title={`No eligible assets match “${query.trim()}”`} /> : null}
            </div>
          ) : null}
        </div>
        {assets.map((asset) => <TradeAssetRow key={asset.playerId} asset={asset} onRemove={() => onRemove(asset.playerId)} onOpenPlayer={onOpenPlayer} />)}
      </div>
    </section>
  );
}

export function leagueRosterAccessibleName(row: LeagueRosterRow): string {
  const position = row.position === "PICK" ? "draft pick" : rosterPositionLabel(row.position);
  const team = row.position === "PICK" ? null : row.team;
  const details = [
    row.name,
    position,
    team,
    row.value === null ? "no league value" : `value ${formatWhole(row.value)}`,
    row.isRookie ? "rookie" : null,
    row.injuryStatus ? `injury status ${row.injuryStatus}` : null,
  ].filter((part): part is string => Boolean(part));
  return details.join(", ");
}

export function LeagueRosterList({
  rows,
  selectedIds,
  onToggle,
  listLabel,
}: {
  rows: LeagueRosterRow[];
  selectedIds: Set<string>;
  onToggle: (id: string) => void;
  listLabel: string;
}) {
  if (rows.length === 0) return <EmptyState title="No players on this roster" />;
  return (
    <ul className="league-roster-list" aria-label={listLabel}>
      {rows.map((row) => {
        const selected = selectedIds.has(row.id);
        return (
          <li key={row.id} className={selected ? "is-selected" : undefined}>
            <label className="league-roster-row">
              <input
                type="checkbox"
                checked={selected}
                disabled={!row.selectable}
                onChange={() => onToggle(row.id)}
                aria-label={leagueRosterAccessibleName(row)}
              />
              <span className="league-roster-main">
                <span className={`asset-position${row.position === "PICK" ? " pick" : ""}`}>{rosterPositionLabel(row.position)}</span>
                <span className="league-roster-name">
                  {/* Phones show the short name; from 760px up the column has room for the full one. */}
                  <strong>
                    <span className="league-roster-name-short">{row.shortName}</span>
                    <span className="league-roster-name-full">{row.name}</span>
                  </strong>
                  {row.isRookie ? <DesignationBadge code="R" label="Rookie" title="Rookie" /> : null}
                  {row.injuryStatus ? <DesignationBadge code={sleeperInjuryTag(row.injuryStatus)} label={`Injury status: ${row.injuryStatus}`} title={row.injuryStatus} tone="warning" /> : null}
                </span>
              </span>
              <span className="league-roster-meta">
                <span>{row.position === "PICK" ? "Pick" : row.team ?? "FA"}</span>
                <b>{row.value === null ? "—" : formatWhole(row.value)}</b>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

export function tradeSideOutcome(leftTotal: number, rightTotal: number): "left" | "right" | "tie" {
  if (leftTotal === rightTotal) return "tie";
  return leftTotal > rightTotal ? "left" : "right";
}

/** Winner → warning; loser → dim; tie keeps the original chart colors. */
export function tradeTrendColors(outcome: "left" | "right" | "tie"): {
  giveColor: string;
  getColor: string;
  giveStrokeWidth: number;
  getStrokeWidth: number;
} {
  if (outcome === "tie") {
    return {
      giveColor: "var(--chart-4)",
      getColor: "var(--chart-3)",
      giveStrokeWidth: 2.3,
      getStrokeWidth: 2.3,
    };
  }
  return {
    giveColor: outcome === "left" ? "var(--winner)" : "var(--dim)",
    getColor: outcome === "right" ? "var(--winner)" : "var(--dim)",
    giveStrokeWidth: outcome === "left" ? 2.3 : 1,
    getStrokeWidth: outcome === "right" ? 2.3 : 1,
  };
}

export function LeagueTradeValueColumn({
  side,
  assets,
  height,
  outcome = "tie",
  adjustment = 0,
}: {
  side: "mine" | "theirs";
  assets: TradeAsset[];
  height: number;
  outcome?: "winner" | "loser" | "tie";
  /** FantasyCalc waiver adjustment credited to this side; drawn as its own bar segment. */
  adjustment?: number;
}) {
  const entries = [...assets]
    .sort((left, right) => left.value - right.value || left.name.localeCompare(right.name))
    .map((asset) => ({
      key: asset.playerId,
      name: compactAssetName(asset.name, asset.position),
      sub: asset.position === "PICK" ? "Pick" : `${rosterPositionLabel(asset.position)}${asset.team ? ` ${asset.team}` : ""}`,
      value: asset.value,
      isAdjustment: false,
    }));
  if (adjustment > 0) {
    entries.push({
      key: "waiver-adjustment",
      name: "Waiver adjustment",
      sub: "Roster spot value",
      value: adjustment,
      isAdjustment: true,
    });
    // Stable sort: the adjustment takes its place by value among the players.
    entries.sort((left, right) => left.value - right.value);
  }
  const names = (
    <div className="league-trade-names">
      {entries.map((entry) => (
        <div className="league-trade-name" key={entry.key} style={{ flexGrow: Math.max(entry.value, 1) }}>
          <strong>{entry.name}</strong>
          <small>{entry.sub}</small>
        </div>
      ))}
    </div>
  );
  return (
    <div className={`league-trade-column ${side}${outcome === "winner" ? " is-winner" : outcome === "tie" ? " is-tie" : ""}`} style={{ height, minHeight: height }}>
      {side === "mine" ? names : null}
      <div className={`league-trade-bar${entries.length === 0 ? " is-empty" : ""}`}>
        {entries.length === 0 ? <span>0</span> : entries.map((entry) => (
          <div className={`league-trade-segment${entry.isAdjustment ? " is-adjustment" : ""}`} key={entry.key} style={{ flexGrow: Math.max(entry.value, 1) }}>
            <span>{formatWhole(entry.value)}</span>
          </div>
        ))}
      </div>
      {side === "theirs" ? names : null}
    </div>
  );
}

type TradeValuePanel = "bars" | "line" | "table";

export function TradeValueDialog({
  give,
  get,
  formatKey,
  marketAssets = [],
  onClose,
  giveLabel = "You give",
  getLabel = "You get",
  title = "Trade value",
  subtitle,
  powerRankingsAfter,
  /** YYYY-MM-DD; historical trades pin the graph to bar totals on this day. */
  valueAnchorDate = null,
  /** The side the viewer is on, so the headline can say "You win". Historical trades have none. */
  viewerSide = null,
}: {
  give: TradeAsset[];
  get: TradeAsset[];
  formatKey: string;
  /** Post-trade power table (League + History cards). */
  powerRankingsAfter?: PowerShiftRow[];
  /** FantasyCalc market rows for this format (used to map owned picks → `FP_*` ids). */
  marketAssets?: TradeAsset[];
  onClose: () => void;
  giveLabel?: string;
  getLabel?: string;
  title?: string;
  subtitle?: ReactNode;
  valueAnchorDate?: string | null;
  viewerSide?: "give" | null;
}) {
  const [panel, setPanel] = useState<TradeValuePanel>("bars");
  const giveTotal = tradeTotal(give);
  const getTotal = tradeTotal(get);
  const adjustment = waiverAdjustments(give, get);
  const giveAdjustedTotal = giveTotal + adjustment.give;
  const getAdjustedTotal = getTotal + adjustment.get;
  const outcome = tradeSideOutcome(giveAdjustedTotal, getAdjustedTotal);
  const maxTotal = Math.max(giveAdjustedTotal, getAdjustedTotal, 1);
  // The party that sends the give side receives the get side, so it comes out ahead when get is worth more.
  const receivedGap = getAdjustedTotal - giveAdjustedTotal;
  const gapSize = Math.abs(receivedGap);
  const gapPercent = gapSize > 0 ? (gapSize / Math.max(Math.min(giveAdjustedTotal, getAdjustedTotal), 1)) * 100 : 0;
  const giveWins = receivedGap > 0;
  const verdict = receivedGap === 0
    ? { text: "Even trade", tone: undefined }
    : viewerSide === "give"
      ? { text: `You ${giveWins ? "win" : "lose"} by ${formatWhole(gapSize)}`, tone: giveWins ? "good" as const : "bad" as const }
      : getLabel === "You get" && giveLabel !== "You give"
        // Multi-team trade: no single counterpart, so judge the selected team only.
        ? { text: `${giveLabel} ${giveWins ? "gains" : "loses"} ${formatWhole(gapSize)}`, tone: undefined }
        : { text: `${giveWins ? giveLabel : getLabel} wins by ${formatWhole(gapSize)}`, tone: undefined };
  const sideHeading = (label: string, fallback: string) => (label === fallback ? label : `${label} sends`);
  const columnHeight = (total: number, count: number): number => {
    if (count === 0) return 48;
    const floor = count * 48 + (count - 1) * 2;
    return Math.max(floor, Math.round((total / maxTotal) * 360));
  };
  const historyRequestIds = useMemo(() => {
    const ids = [...give, ...get].map((asset) => resolveValueHistoryPlayerId(asset, marketAssets));
    return [...new Set(ids)].sort();
  }, [get, give, marketAssets]);
  const historyQuery = useQuery({
    queryKey: ["fantasycalc-value-history", formatKey, historyRequestIds],
    queryFn: async () => {
      // /api/value-history allows at most 24 playerIds per request.
      const chunkSize = 24;
      const responses = await Promise.all(
        Array.from({ length: Math.ceil(historyRequestIds.length / chunkSize) }, (_, index) =>
          api.getValueHistory({
            formatKey,
            playerIds: historyRequestIds.slice(index * chunkSize, (index + 1) * chunkSize),
          }),
        ),
      );
      return {
        formatKey: responses[0]?.formatKey ?? formatKey,
        series: responses.flatMap((response) => response.series),
      };
    },
    enabled: historyRequestIds.length > 0,
  });
  const historyByPlayerId = useMemo(() => {
    const byMarketId = new Map((historyQuery.data?.series ?? []).map((series) => [series.playerId, series]));
    const byAssetId = new Map<string, ValueHistorySeries>();
    for (const asset of [...give, ...get]) {
      const marketId = resolveValueHistoryPlayerId(asset, marketAssets);
      const series = byMarketId.get(marketId);
      if (!series) continue;
      byAssetId.set(asset.playerId, { ...series, playerId: asset.playerId });
    }
    return byAssetId;
  }, [get, give, historyQuery.data, marketAssets]);
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    node.scrollTop = 0;
  }, []);
  const chartLabel = [
    `${giveLabel} sends ${give.length ? give.map((asset) => `${asset.name} ${formatWhole(asset.value)}`).join(", ") : "nothing"}, total ${formatWhole(giveAdjustedTotal)}${adjustment.give > 0 ? ` including a waiver adjustment of ${formatWhole(adjustment.give)}` : ""}`,
    `${getLabel} sends ${get.length ? get.map((asset) => `${asset.name} ${formatWhole(asset.value)}`).join(", ") : "nothing"}, total ${formatWhole(getAdjustedTotal)}${adjustment.get > 0 ? ` including a waiver adjustment of ${formatWhole(adjustment.get)}` : ""}`,
  ].join(" ");
  const { giveColor, getColor, giveStrokeWidth, getStrokeWidth } = tradeTrendColors(outcome);

  let panelBody: ReactNode;
  switch (panel) {
    case "bars":
      panelBody = (
        <div className="league-trade-chart" role="img" aria-label={chartLabel}>
          <div className="league-trade-side">
            <LeagueTradeValueColumn
              side="mine"
              assets={give}
              height={columnHeight(giveAdjustedTotal, give.length + (adjustment.give > 0 ? 1 : 0))}
              outcome={outcome === "left" ? "winner" : outcome === "tie" ? "tie" : "loser"}
              adjustment={adjustment.give}
            />
            <div className="league-trade-total"><span>Total trade value</span><strong>{formatWhole(giveAdjustedTotal)}</strong></div>
          </div>
          <div className="league-trade-side">
            <LeagueTradeValueColumn
              side="theirs"
              assets={get}
              height={columnHeight(getAdjustedTotal, get.length + (adjustment.get > 0 ? 1 : 0))}
              outcome={outcome === "right" ? "winner" : outcome === "tie" ? "tie" : "loser"}
              adjustment={adjustment.get}
            />
            <div className="league-trade-total"><span>Total trade value</span><strong>{formatWhole(getAdjustedTotal)}</strong></div>
          </div>
        </div>
      );
      break;
    case "line":
      panelBody = (
        <AggregateTradeHistory
          give={give}
          get={get}
          historyByPlayerId={historyByPlayerId}
          isLoading={historyRequestIds.length > 0 && historyQuery.isPending}
          anchorDate={valueAnchorDate}
          giveColor={giveColor}
          getColor={getColor}
          giveStrokeWidth={giveStrokeWidth}
          getStrokeWidth={getStrokeWidth}
        />
      );
      break;
    case "table":
      panelBody = powerRankingsAfter && powerRankingsAfter.length > 0 ? (
        <section className="trade-power" aria-label="Power rankings after this trade">
          <table className="trade-power-table">
            <thead>
              <tr><th scope="col">#</th><th scope="col">Team</th><th scope="col" className="trade-power-num">Power</th><th scope="col" className="trade-power-num">Change</th></tr>
            </thead>
            <tbody>
              {powerRankingsAfter.map((row) => (
                <tr key={row.rosterId} className={row.isUser ? "is-user" : row.isParty ? "is-partner" : undefined}>
                  <td className="trade-power-rank">{row.rank}</td>
                  <td className="trade-power-team">{row.teamName}</td>
                  <td className="trade-power-num">{formatWhole(row.totalValue)}</td>
                  <td className="trade-power-num">
                    {!row.isParty ? (
                      <span className="trade-power-same">—</span>
                    ) : row.rank < row.previousRank ? (
                      <span className="trade-power-up"><MoveTriangle direction="up" />{row.previousRank - row.rank}</span>
                    ) : row.rank > row.previousRank ? (
                      <span className="trade-power-down"><MoveTriangle direction="down" />{row.rank - row.previousRank}</span>
                    ) : (
                      <span className="trade-power-same">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null;
      break;
    default: {
      const _exhaustive: never = panel;
      panelBody = _exhaustive;
      break;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="league-trade-dialog">
        <DialogCloseButton label="Close trade value" />
        <DialogHeader className="league-trade-dialog-heading">
          <DialogTitle className="league-trade-dialog-eyebrow">{title}</DialogTitle>
          <p className={`league-trade-verdict${verdict.tone ? ` is-${verdict.tone}` : ""}`}>{verdict.text}</p>
          {subtitle ? <span className="league-trade-dialog-subtitle">{subtitle}</span> : null}
        </DialogHeader>
        <div className="league-trade-dialog-body" ref={bodyRef}>
          <CardHero
            ariaLabel="Trade totals"
            items={[
              { label: sideHeading(giveLabel, "You give"), value: formatWhole(giveAdjustedTotal), sub: `${give.length} ${give.length === 1 ? "asset" : "assets"}` },
              { label: sideHeading(getLabel, "You get"), value: formatWhole(getAdjustedTotal), sub: adjustment.get > 0 ? `incl. ${formatWhole(adjustment.get)} adj.` : `${get.length} ${get.length === 1 ? "asset" : "assets"}`, valueTone: viewerSide === "give" && receivedGap > 0 ? "good" : undefined },
              { label: "Difference", value: receivedGap === 0 ? "0" : `${receivedGap > 0 ? "+" : "−"}${formatWhole(gapSize)}`, sub: receivedGap === 0 ? "Even" : `${receivedGap > 0 ? "+" : "−"}${gapPercent.toFixed(1)}% of smaller side`, valueTone: viewerSide === "give" && receivedGap !== 0 ? (receivedGap > 0 ? "good" : "bad") : undefined },
            ]}
          />
          <SegmentedControl
            className="trade-value-panel-tabs"
            value={panel}
            onChange={setPanel}
            label="Trade value view"
            options={[
              { value: "bars", label: "Value" },
              { value: "line", label: "Trend" },
              { value: "table", label: "Power" },
            ]}
          />
          {panelBody}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function LeagueRosterCard({
  label,
  title,
  count,
  countNoun,
  action,
  children,
}: {
  label: string;
  title: string;
  /** How many rows the list holds, shown beside the title because the box shows only eight at a time. */
  count: number;
  /** What the count is of, for screen readers: `["asset", "assets"]`. */
  countNoun: readonly [singular: string, plural: string];
  action?: ReactNode;
  children: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  // A fade over the last visible row while more rows are below it.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const update = () => setHasMoreBelow(node.scrollHeight - node.scrollTop - node.clientHeight > 1);
    update();
    node.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [count]);
  return (
    <section className={`league-roster-card${hasMoreBelow ? " has-more-below" : ""}`} aria-label={label}>
      <header className="league-roster-heading">
        <h3>
          <span className="league-roster-title">{title}</span>
          {count > 0 ? (
            <span className="league-roster-count">
              <span aria-hidden="true">· </span>{count}<span className="sr-only"> {count === 1 ? countNoun[0] : countNoun[1]}</span>
            </span>
          ) : null}
        </h3>
        {action}
      </header>
      <div className="league-roster-scroll" ref={scrollRef}>{children}</div>
    </section>
  );
}

export function LeagueAdjustedTrade({
  mine,
  partners,
  assetById,
  theirRosterId,
  giveIds,
  getIds,
  recordByRosterId,
  formatKey,
  powerRankings,
  onPartnerChange,
  onToggle,
}: {
  mine: TradeTeam;
  partners: TradeTeam[];
  assetById: Map<string, TradeAsset>;
  theirRosterId: number | null;
  giveIds: string[];
  getIds: string[];
  recordByRosterId: ReadonlyMap<number, TeamRecord>;
  formatKey: string;
  powerRankings: readonly PowerRankingRow[];
  onPartnerChange: (rosterId: number | null) => void;
  onToggle: (side: "give" | "get", id: string) => void;
}) {
  const hintId = useId();
  const [isResultOpen, setIsResultOpen] = useState(false);
  const theirs = partners.find((team) => team.rosterId === theirRosterId) ?? null;
  const give = giveIds.flatMap((id) => assetById.get(id) ?? []);
  const get = getIds.flatMap((id) => assetById.get(id) ?? []);
  const readinessHint = tradeReadinessHint("league", { hasPartner: theirs !== null, giveCount: give.length, getCount: get.length });
  const canAnalyze = readinessHint === null;
  const myRows = useMemo(() => buildLeagueRosterRows(mine.players, mine.ownedPicks, assetById), [assetById, mine]);
  const theirRows = useMemo(
    () => theirs ? buildLeagueRosterRows(theirs.players, theirs.ownedPicks, assetById) : [],
    [assetById, theirs],
  );
  const selectedGive = useMemo(() => new Set(giveIds), [giveIds]);
  const selectedGet = useMemo(() => new Set(getIds), [getIds]);
  const includePickValueInTotal = formatKey.startsWith("dynasty");
  const powerRankingsAfter = useMemo(
    () => theirs && powerRankings.length > 0
      ? powerRankingsAfterTrade(powerRankings, {
        myRosterId: mine.rosterId,
        partnerRosterId: theirs.rosterId,
        give,
        get,
        includePickValueInTotal,
      })
      : undefined,
    [theirs, powerRankings, mine.rosterId, give, get, includePickValueInTotal],
  );

  return (
    <>
      <div className="trade-columns league-adjusted">
        <LeagueRosterCard label={`${mine.teamName} roster`} title={mine.teamName} count={myRows.length} countNoun={["asset", "assets"]}>
          <LeagueRosterList rows={myRows} selectedIds={selectedGive} onToggle={(id) => onToggle("give", id)} listLabel={`${mine.teamName} assets`} />
        </LeagueRosterCard>
        {theirs ? (
          <LeagueRosterCard
            key={`roster-${theirs.rosterId}`}
            label={`${theirs.teamName} roster`}
            title={theirs.teamName}
            count={theirRows.length}
            countNoun={["asset", "assets"]}
            action={<button type="button" className="league-partner-change" aria-label="Change trade partner" onClick={() => onPartnerChange(null)}>Change</button>}
          >
            <LeagueRosterList rows={theirRows} selectedIds={selectedGet} onToggle={(id) => onToggle("get", id)} listLabel={`${theirs.teamName} assets`} />
          </LeagueRosterCard>
        ) : (
          <LeagueRosterCard key="partner-picker" label="Trade partners" title="Trade partner" count={partners.length} countNoun={["team", "teams"]}>
            {partners.length === 0 ? <EmptyState title="No other teams in this league" /> : (
              // One partner at a time: each row is a button that opens that team's roster, not a checkbox.
              <ul className="league-roster-list" aria-label="Choose a trade partner">
                {partners.map((team) => {
                  const record = team.record ?? recordByRosterId.get(team.rosterId);
                  const recordLabel = record ? formatTeamRecord(record) : "—";
                  return (
                    <li key={team.rosterId}>
                      <button
                        type="button"
                        className="league-roster-row league-team-row"
                        onClick={() => onPartnerChange(team.rosterId)}
                        aria-label={record ? `Trade with ${team.teamName}, ${recordLabel}` : `Trade with ${team.teamName}`}
                      >
                        <span className="league-roster-main">
                          <span className="league-roster-name"><strong>{team.teamName}</strong></span>
                        </span>
                        <span className="league-roster-meta"><span>{recordLabel}</span></span>
                        <span className="league-team-row-chevron"><ChevronGlyph /></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </LeagueRosterCard>
        )}
      </div>
      <div className="trade-calculate-wrap">
        <Button type="button" className="w-full" disabled={!canAnalyze} aria-describedby={canAnalyze ? undefined : hintId} onClick={() => setIsResultOpen(true)}>Analyze trade</Button>
        {readinessHint ? <span id={hintId} className="trade-readiness-hint">{readinessHint}</span> : null}
      </div>
      {isResultOpen && canAnalyze && theirs ? (
        <TradeValueDialog
          give={give}
          get={get}
          giveLabel={mine.teamName}
          getLabel={theirs.teamName}
          viewerSide="give"
          formatKey={formatKey}
          marketAssets={[...assetById.values()]}
          powerRankingsAfter={powerRankingsAfter}
          onClose={() => setIsResultOpen(false)}
        />
      ) : null}
    </>
  );
}

type HistoricalTradeDisplayAsset = {
  key: string;
  name: string;
  meta: string;
  value: number;
  note: string | null;
  playerId?: string;
};

export function historicalCurrentOccupant(team: HistoricalTradeTeam, league: League): TradeTeam | undefined {
  if (team.ownerId !== null && league.tradeTeams.some((current) => current.ownerId === team.ownerId)) return undefined;
  return league.tradeTeams.find((current) => current.rosterId === team.rosterId);
}

export function HistoricalTeamName({ team, league }: { team: HistoricalTradeTeam; league: League }) {
  const currentOccupant = historicalCurrentOccupant(team, league);
  return <>{team.teamName}{currentOccupant ? <small className="historical-team-current">({currentOccupant.teamName})</small> : null}</>;
}

export function HistoricalTeamMatchup({ trade, league }: { trade: HistoricalTrade; league: League }) {
  if (trade.teams.length !== 2) return <>{trade.teams.length}-team trade</>;
  const first = trade.teams[0];
  const second = trade.teams[1];
  if (!first || !second) return <>Trade</>;
  return <><HistoricalTeamName team={first} league={league} /><i className="historical-team-separator" aria-hidden="true">↔</i><HistoricalTeamName team={second} league={league} /></>;
}

export function historicalPickValue(assets: TradeAsset[], season: number, round: number, originalRosterId?: number | null, ownedPicks: TradeAsset[] = []): TradeAsset | undefined {
  return resolveHistoricalPickAsset(assets, ownedPicks, season, round, originalRosterId);
}

export function historicalReceivedAssets(
  team: HistoricalTradeTeam,
  assets: TradeAsset[],
  tradeId: string,
  currentSeason: number,
  ownedPicks: TradeAsset[] = [],
): { display: HistoricalTradeDisplayAsset[]; valued: TradeAsset[] } {
  const byPlayerId = new Map(assets.filter((asset) => asset.position !== "PICK").map((asset) => [asset.playerId, asset]));
  const display: HistoricalTradeDisplayAsset[] = [];
  const valued: TradeAsset[] = [];
  for (const player of team.assets.players) {
    const current = byPlayerId.get(player.playerId);
    display.push({
      key: `${tradeId}:${team.rosterId}:player:${player.playerId}`,
      name: player.name,
      meta: player.position,
      value: current?.value ?? 0,
      note: current ? null : "no current value",
      playerId: player.playerId,
    });
    valued.push(current ?? {
      formatKey: assets[0]?.formatKey ?? "historical",
      playerId: player.playerId,
      name: player.name,
      team: null,
      position: "PICK",
      overallRank: 9999,
      positionRank: 9999,
      value: 0,
      trend30Day: null,
      isRookie: false,
    });
  }
  for (const pick of team.assets.picks) {
    const draftedPlayer = pick.draftedPlayerId ? byPlayerId.get(pick.draftedPlayerId) : undefined;
    if (pick.draftedPlayerId) {
      const draftedPlayerName = draftedPlayer?.name ?? pick.draftedPlayerName ?? pick.description;
      display.push({
        key: `${tradeId}:${team.rosterId}:pick:${pick.season}:${pick.round}:${pick.fromRosterId ?? "unknown"}`,
        name: draftedPlayerName,
        meta: `via ${pick.description}`,
        value: draftedPlayer?.value ?? 0,
        note: draftedPlayer ? null : "no current value",
        playerId: pick.draftedPlayerId,
      });
      valued.push(draftedPlayer ? {
        ...draftedPlayer,
        playerId: `historical:${tradeId}:${team.rosterId}:${draftedPlayer.playerId}`,
      } : {
        formatKey: assets[0]?.formatKey ?? "historical",
        playerId: `historical:${tradeId}:${team.rosterId}:${pick.draftedPlayerId}`,
        name: draftedPlayerName,
        team: null,
        position: "PICK",
        overallRank: 9999,
        positionRank: 9999,
        value: 0,
        trend30Day: null,
        isRookie: false,
      });
      continue;
    }
    const originalRosterId = pick.originalRosterId ?? null;
    const current = pick.season > currentSeason
      ? resolveHistoricalPickAsset(assets, ownedPicks, pick.season, pick.round, originalRosterId)
      : undefined;
    const note = pick.season <= currentSeason ? "pick already used" : current ? null : "no current pick value";
    const value = current?.value ?? 0;
    display.push({
      key: `${tradeId}:${team.rosterId}:pick:${pick.season}:${pick.round}:${pick.fromRosterId ?? "unknown"}`,
      name: pick.description,
      meta: "Draft pick",
      value,
      note,
    });
    valued.push(current ? { ...current, playerId: `historical:${tradeId}:${team.rosterId}:${current.playerId}` } : {
      formatKey: assets[0]?.formatKey ?? "historical",
      playerId: `historical:${tradeId}:${team.rosterId}:pick:${pick.season}:${pick.round}`,
      name: pick.description,
      team: null,
      position: "PICK",
      overallRank: 9999,
      positionRank: 9999,
      value: 0,
      trend30Day: null,
      isRookie: false,
    });
  }
  if (team.assets.faabReceived > 0) {
    display.push({
      key: `${tradeId}:${team.rosterId}:faab`,
      name: `$${team.assets.faabReceived} FAAB`,
      meta: "Waiver budget",
      value: 0,
      note: "not valued",
    });
  }
  return { display, valued };
}

export function historicalPerspectiveAssets(
  trade: HistoricalTrade,
  selected: HistoricalTradeTeam,
  assets: TradeAsset[],
  currentSeason: number,
  ownedPicks: TradeAsset[] = [],
): {
  give: { display: HistoricalTradeDisplayAsset[]; valued: TradeAsset[] };
  get: { display: HistoricalTradeDisplayAsset[]; valued: TradeAsset[] };
} {
  const received = historicalReceivedAssets(selected, assets, trade.id, currentSeason, ownedPicks);
  const otherTeams = trade.teams.filter((team) => team.rosterId !== selected.rosterId);
  const outgoingPlayers = otherTeams.flatMap((team) => team.assets.players.filter((player) => player.fromRosterId === selected.rosterId || (trade.teams.length === 2 && player.fromRosterId === null)));
  const outgoingPicks = otherTeams.flatMap((team) => team.assets.picks.filter((pick) => pick.fromRosterId === selected.rosterId || (trade.teams.length === 2 && pick.fromRosterId === null)));
  const outgoingFaab = trade.teams.length === 2 ? (otherTeams[0]?.assets.faabReceived ?? 0) : 0;
  const gaveTeam: HistoricalTradeTeam = {
    rosterId: selected.rosterId,
    ownerId: selected.ownerId,
    teamName: selected.teamName,
    isUserTeam: selected.isUserTeam,
    assets: { players: outgoingPlayers, picks: outgoingPicks, faabReceived: outgoingFaab },
  };
  return { give: historicalReceivedAssets(gaveTeam, assets, `${trade.id}:gave`, currentSeason, ownedPicks), get: received };
}

export function compactHistoricalAssets(team: HistoricalTradeTeam): string {
  const labels = [
    ...team.assets.players.map((player) => player.name),
    ...team.assets.picks.map((pick) => pick.description),
    ...(team.assets.faabReceived > 0 ? [`$${team.assets.faabReceived} FAAB`] : []),
  ];
  if (labels.length === 0) return "No assets listed";
  const shown = labels.slice(0, 3).join(" · ");
  return labels.length > 3 ? `${shown} · +${labels.length - 3} more` : shown;
}

export function TradeHistoryView({ dashboard, league }: { dashboard: Dashboard; league: League }) {
  const queryClient = useQueryClient();
  const refreshRequested = useRef<string | null>(null);
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number | "all">(dashboard.season);
  const formatAssets = useMemo(
    () => dashboard.seasonLongRankings.filter((row) => row.formatKey === league.seasonLongFormat.key),
    [dashboard.seasonLongRankings, league.seasonLongFormat.key],
  );
  const ownedPicks = useMemo(
    () => league.tradeTeams.flatMap((team) => team.ownedPicks),
    [league.tradeTeams],
  );
  // The payload marks the viewer's own team, so it lives under the viewer's key and is cleared on an account change.
  const viewer = useViewerIdentity();
  const queryKey = personalQueryKey(viewer, "historical-trades", league.id, selectedSeason);
  const tradesQuery = useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await api.getHistoricalTrades(selectedSeason === "all"
          ? { leagueId: league.id, refresh: false }
          : { leagueId: league.id, refresh: false, season: selectedSeason });
      } catch (error) {
        signOutForPersonalData(error);
        throw error;
      }
    },
    staleTime: Infinity,
  });

  useEffect(() => {
    const refreshKey = `${league.id}:${selectedSeason}`;
    if (!tradesQuery.data?.isStale || refreshRequested.current === refreshKey) return;
    refreshRequested.current = refreshKey;
    void api.getHistoricalTrades(selectedSeason === "all"
      ? { leagueId: league.id, refresh: true }
      : { leagueId: league.id, refresh: true, season: selectedSeason })
      .then((fresh) => queryClient.setQueryData(queryKey, fresh))
      .catch((error: unknown) => {
        signOutForPersonalData(error);
      });
  }, [league.id, queryClient, queryKey, selectedSeason, tradesQuery.data?.isStale]);

  useEffect(() => {
    setSelectedSeason(dashboard.season);
    setSelectedTradeId(null);
    refreshRequested.current = null;
  }, [dashboard.season, league.id]);

  useEffect(() => {
    if (selectedSeason === "all" || !tradesQuery.data?.seasons.length || tradesQuery.data.seasons.includes(selectedSeason)) return;
    setSelectedSeason(tradesQuery.data.seasons[0] ?? dashboard.season);
  }, [dashboard.season, selectedSeason, tradesQuery.data?.seasons]);

  const selectedTrade = tradesQuery.data?.trades.find((trade) => trade.id === selectedTradeId) ?? null;
  const selectedTeam = selectedTrade?.teams.find((team) => team.isUserTeam) ?? selectedTrade?.teams[0] ?? null;
  const perspective = selectedTrade && selectedTeam
    ? historicalPerspectiveAssets(selectedTrade, selectedTeam, formatAssets, dashboard.season, ownedPicks)
    : null;
  const counterpart = selectedTrade && selectedTeam && selectedTrade.teams.length === 2
    ? selectedTrade.teams.find((team) => team.rosterId !== selectedTeam.rosterId) ?? null
    : null;
  const powerRankings = league.seasonLongFormat.isDynasty
    ? league.powerRankingsDynasty
    : league.powerRankingsSeasonLong;
  // "As of the trade date": History reuses today's FantasyCalc valued give/get
  // (same assets as the winner call) plus current league power rows — same
  // powerRankingsAfterTrade deltas as League mode, not a historical rebuild.
  const powerRankingsAfter = useMemo(
    () => selectedTeam && counterpart && perspective && powerRankings.length > 0
      ? powerRankingsAfterTrade(powerRankings, {
        myRosterId: selectedTeam.rosterId,
        partnerRosterId: counterpart.rosterId,
        give: perspective.give.valued,
        get: perspective.get.valued,
        includePickValueInTotal: league.seasonLongFormat.isDynasty,
      })
      : undefined,
    [counterpart, perspective, powerRankings, selectedTeam, league.seasonLongFormat.isDynasty],
  );
  const grouped = useMemo(() => {
    const groups = new Map<number, HistoricalTrade[]>();
    for (const trade of tradesQuery.data?.trades ?? []) groups.set(trade.season, [...(groups.get(trade.season) ?? []), trade]);
    return [...groups.entries()].sort(([a], [b]) => b - a);
  }, [tradesQuery.data?.trades]);
  // Value since the trade, for each two-team card: every player's FantasyCalc history in one batched query.
  const sparkSideIds = useMemo(() => new Map((tradesQuery.data?.trades ?? [])
    .filter((trade) => trade.teams.length === 2)
    .slice(0, 40)
    .map((trade) => [trade.id, trade.teams.map((team) => historicalReceivedAssets(team, formatAssets, trade.id, dashboard.season, ownedPicks).valued
      .map((asset) => resolveValueHistoryPlayerId(asset, formatAssets)))])), [dashboard.season, formatAssets, ownedPicks, tradesQuery.data?.trades]);
  const sparkHistoryIds = useMemo(() => [...new Set([...sparkSideIds.values()].flat(2))].sort(), [sparkSideIds]);
  const sparkHistoryQuery = useQuery({
    queryKey: ["fantasycalc-value-history", league.seasonLongFormat.key, sparkHistoryIds],
    queryFn: async () => {
      // /api/value-history allows at most 24 playerIds per request.
      const chunkSize = 24;
      const responses = await Promise.all(Array.from({ length: Math.ceil(sparkHistoryIds.length / chunkSize) }, (_, index) =>
        api.getValueHistory({ formatKey: league.seasonLongFormat.key, playerIds: sparkHistoryIds.slice(index * chunkSize, (index + 1) * chunkSize) })));
      // Same shape as the trade dialog's query: both can share this cache key (e.g. one trade in the season).
      return {
        formatKey: responses[0]?.formatKey ?? league.seasonLongFormat.key,
        series: responses.flatMap((response) => response.series),
      };
    },
    enabled: sparkHistoryIds.length > 0,
    staleTime: 30 * 60 * 1000,
  });
  const sparkPointsById = useMemo(() => new Map((sparkHistoryQuery.data?.series ?? []).map((series) => [series.playerId, series.points])), [sparkHistoryQuery.data]);
  const renderTradeRows = (trades: HistoricalTrade[]) => trades.map((trade) => {
    // Same waiver-adjusted totals as the dialog this row opens, so the two never name different winners.
    const receivedTotals = adjustedReceivedTotals(trade.teams.map((team) => historicalReceivedAssets(team, formatAssets, trade.id, dashboard.season, ownedPicks).valued));
    const teamValues = trade.teams.map((team, index) => ({ team, value: receivedTotals[index] ?? 0 }));
    const rankedTeams = [...teamValues].sort((a, b) => b.value - a.value);
    const leadingTeam = rankedTeams[0];
    const maxValue = leadingTeam?.value ?? 0;
    const winners = teamValues.filter((row) => row.value === maxValue);
    const runnerUp = rankedTeams[1]?.value ?? maxValue;
    return (
      <button
        type="button"
        className="trade-history-row"
        key={trade.id}
        onClick={() => setSelectedTradeId(trade.id)}
      >
        <span className="trade-history-row-heading"><span>Week {trade.week} · {trade.season}</span><strong><HistoricalTeamMatchup trade={trade} league={league} /></strong></span>
        {/* Two-team trades: the header already names both teams in this order, so lines show only the assets (names stay for screen readers). */}
        <span className="trade-history-assets">{trade.teams.map((team) => <span key={team.rosterId}><b className={trade.teams.length === 2 ? "sr-only" : undefined}><HistoricalTeamName team={team} league={league} /></b>{compactHistoricalAssets(team)}</span>)}</span>
        {(() => {
          const sides = sparkSideIds.get(trade.id);
          if (!sides || sides.length !== 2 || sparkPointsById.size === 0) return null;
          const [first, second] = trade.teams;
          const leaderIndex = winners.length !== 1 || !leadingTeam ? null : leadingTeam.team.rosterId === first?.rosterId ? 0 : 1;
          return (
            <TradeValueSpark
              rows={valueSinceTrade(sides[0] ?? [], sides[1] ?? [], sparkPointsById, trade.createdAt.slice(0, 10))}
              names={[first?.teamName ?? "", second?.teamName ?? ""] as const}
              leader={leaderIndex}
            />
          );
        })()}
        <span className="trade-history-winner">{winners.length !== 1 || !leadingTeam ? "Even" : <><HistoricalTeamName team={leadingTeam.team} league={league} /> won · +{formatWhole(Math.max(0, maxValue - runnerUp))}</>}</span>
      </button>
    );
  });

  if (tradesQuery.isPending) return <div className="trade-history-loading" aria-live="polite"><span className="loading-shimmer" /><span className="loading-shimmer" /><span className="loading-shimmer" /></div>;
  if (tradesQuery.isError) return <SectionError title="Trade history didn’t load." onRetry={() => void tradesQuery.refetch()} retrying={tradesQuery.isFetching} compact />;
  return (
    <div className="trade-history-view">
      {/* Same pill as the Team stats toolbar: caption inside the control, left-aligned. */}
      <SelectField label="Season" className="trade-history-filter"
          aria-label="Trade history season"
          value={selectedSeason}
          onChange={(event) => {
            const nextSeason = event.target.value === "all" ? "all" : Number(event.target.value);
            setSelectedSeason(nextSeason);
            setSelectedTradeId(null);
            refreshRequested.current = null;
          }}
        >
          {tradesQuery.data.seasons.map((season) => <option key={season} value={season}>{season}</option>)}
          <option value="all">All seasons</option>
        </SelectField>
      {tradesQuery.data.sourceErrors.length ? <p className="trade-history-source-note">{tradesQuery.data.sourceErrors.join(" ")}</p> : null}
      {!tradesQuery.data.trades.length ? (
        <div className="empty-inline empty-stack">
          <strong>{league.seasonLongFormat.isDynasty ? "No trades in league history" : "No trades yet this season"}</strong>
          <span>
            {league.seasonLongFormat.isDynasty
              ? "Past trades will appear here once they are made, with a winner call based on today's values."
              : "When a trade goes through, it will show up here with a winner call based on today's values."}
          </span>
        </div>
      ) : selectedSeason === "all" ? grouped.map(([season, trades]) => (
        <section className="trade-history-season" key={season} aria-labelledby={`trade-history-${league.id}-${season}`}>
          <h2 id={`trade-history-${league.id}-${season}`}>{season}</h2>
          <div className="trade-history-list">{renderTradeRows(trades)}</div>
        </section>
      )) : <div className="trade-history-list">{renderTradeRows(tradesQuery.data.trades)}</div>}
      {selectedTrade && selectedTeam && perspective ? (
        <TradeValueDialog
          give={perspective.give.valued}
          get={perspective.get.valued}
          giveLabel={selectedTeam.teamName}
          getLabel={counterpart ? counterpart.teamName : "You get"}
          subtitle={<>Week {selectedTrade.week}, {selectedTrade.season} · <HistoricalTeamMatchup trade={selectedTrade} league={league} /></>}
          formatKey={league.seasonLongFormat.key}
          marketAssets={formatAssets}
          valueAnchorDate={selectedTrade.createdAt.slice(0, 10)}
          powerRankingsAfter={powerRankingsAfter}
          onClose={() => setSelectedTradeId(null)}
        />
      ) : null}
    </div>
  );
}

type TradeCalculatorProps = {
  dashboard: Dashboard;
  league: League;
  tradeMode: TradeMode;
  onTradeModeChange: (mode: TradeMode) => void;
  onOpenPlayer: (playerId: string) => void;
  /** Partner from the URL (a link into this tool); an unknown roster id shows the picker. */
  initialPartnerRosterId?: number | null;
  /** Called when the user picks or clears a partner, so the URL can follow. */
  onPartnerSelect?: (rosterId: number | null) => void;
  /** Hands a question to the Ask sheet (an Assistant card's follow-up). */
  onAsk?: (question: string) => void;
};

/**
 * The trade in progress is stored per viewer and league (`trade-draft.ts`).
 * Keying the calculator on that scope starts a different league, or a
 * different account, from its own stored trade instead of the previous one's.
 */
/**
 * The calculator on screen for each stored trade. An Undo toast can outlive the calculator that
 * raised it (leave Trade and come back inside the toast's lifetime), so its callback looks the
 * current one up here instead of holding on to the instance it came from.
 */
const liveTradeDrafts = new Map<string, (patch: Partial<TradeDraft>) => void>();

/** Puts part of a trade back: on the open calculator if there is one, otherwise in the stored trade for the next visit. */
function restoreTradeDraft(draftKey: string, patch: Partial<TradeDraft>) {
  const live = liveTradeDrafts.get(draftKey);
  if (live) {
    live(patch);
    return;
  }
  const storage = sessionTradeDraftStorage();
  writeTradeDraft(storage, draftKey, { ...readTradeDraft(storage, draftKey), ...patch });
}

export function TradeCalculator(props: TradeCalculatorProps) {
  const viewer = useViewerIdentity();
  const draftKey = tradeDraftStorageKey(viewerQueryScope(viewer), props.league.id);
  return <TradeCalculatorForLeague key={draftKey} draftKey={draftKey} {...props} />;
}

function TradeCalculatorForLeague({
  dashboard,
  league,
  tradeMode,
  onTradeModeChange,
  onOpenPlayer,
  initialPartnerRosterId = null,
  onPartnerSelect,
  onAsk,
  draftKey,
}: TradeCalculatorProps & { draftKey: string }) {
  const userTeam = league.tradeTeams.find((team) => team.isUser) ?? league.tradeTeams[0];
  // Leaving the Trade tab unmounts this view, so the trade opens from sessionStorage: the same
  // partner and players come back after a tab switch or a reload, minus anything the league lost.
  const [openingDraft] = useState<TradeDraft>(() => {
    const stored = pruneTradeDraft(readTradeDraft(sessionTradeDraftStorage(), draftKey), {
      partnerRosterIds: new Set(league.tradeTeams.filter((team) => team.rosterId !== userTeam?.rosterId).map((team) => team.rosterId)),
      assetIds: new Set([
        ...dashboard.seasonLongRankings.map((row) => row.playerId),
        ...league.tradeTeams.flatMap((team) => team.ownedPicks.map((pick) => pick.playerId)),
      ]),
    });
    return openingTradeDraft(stored, initialPartnerRosterId);
  });
  const [giveIds, setGiveIds] = useState<string[]>(openingDraft.giveIds);
  const [getIds, setGetIds] = useState<string[]>(openingDraft.getIds);
  const [isResultOpen, setIsResultOpen] = useState(false);
  const marketHintId = useId();
  const [theirRosterId, setTheirRosterId] = useState<number | null>(openingDraft.partnerRosterId);
  useEffect(() => {
    writeTradeDraft(sessionTradeDraftStorage(), draftKey, { partnerRosterId: theirRosterId, giveIds, getIds });
  }, [draftKey, getIds, giveIds, theirRosterId]);
  // Market mode in a dynasty league can flip between the league's dynasty
  // values and its redraft twin (same teams/QBs/scoring, redraft market).
  const [marketBasis, setMarketBasis] = useState<"dynasty" | "redraft">("dynasty");
  const isDynastyLeague = league.seasonLongFormat.isDynasty;
  const marketFormatKey = isDynastyLeague && marketBasis === "redraft"
    ? redraftTwinFormat(league.seasonLongFormat).key
    : league.seasonLongFormat.key;
  const assets = useMemo(() => dashboard.seasonLongRankings.filter((row) => row.formatKey === league.seasonLongFormat.key).sort((a, b) => a.overallRank - b.overallRank), [dashboard.seasonLongRankings, league.seasonLongFormat.key]);
  const marketAssets = useMemo(() => dashboard.seasonLongRankings.filter((row) => row.formatKey === marketFormatKey).sort((a, b) => a.overallRank - b.overallRank), [dashboard.seasonLongRankings, marketFormatKey]);
  const teamPickAssets = useMemo(() => league.tradeTeams.flatMap((team) => team.ownedPicks), [league.tradeTeams]);
  const assetById = useMemo(() => new Map([...assets, ...teamPickAssets].map((asset) => [asset.playerId, asset])), [assets, teamPickAssets]);
  // Picks have no redraft market price, so under a redraft flip they are
  // not resolvable in Market mode and drop out of both sides.
  const marketAssetById = useMemo(
    () => new Map([...marketAssets, ...(marketFormatKey === league.seasonLongFormat.key ? teamPickAssets : [])].map((asset) => [asset.playerId, asset])),
    [marketAssets, marketFormatKey, league.seasonLongFormat.key, teamPickAssets],
  );
  const activeAssetById = tradeMode === "market" ? marketAssetById : assetById;
  const activeAssets = tradeMode === "market" ? marketAssets : assets;
  const give = giveIds.flatMap((id) => activeAssetById.get(id) ?? []);
  const get = getIds.flatMap((id) => activeAssetById.get(id) ?? []);
  const selectedIds = new Set([...giveIds, ...getIds]);
  const mine = userTeam;
  const recordByRosterId = useMemo(() => {
    const records = new Map<number, TeamRecord>();
    for (const ranking of [league.powerRankingsWeek, league.powerRankingsSeasonLong, league.powerRankingsDynasty]) {
      for (const team of ranking) {
        if (!records.has(team.rosterId)) records.set(team.rosterId, team.record);
      }
    }
    for (const team of league.tradeTeams) {
      if (team.record) records.set(team.rosterId, team.record);
    }
    return records;
  }, [league.powerRankingsDynasty, league.powerRankingsSeasonLong, league.powerRankingsWeek, league.tradeTeams]);
  const partner = league.tradeTeams.find((team) => team.rosterId === theirRosterId && team.rosterId !== mine?.rosterId) ?? null;
  const unrestrictedAssets = activeAssets.filter((asset) => !selectedIds.has(asset.playerId));

  // A restored partner is not in the URL yet (leaving the tab clears it), so put it back once.
  const onPartnerSelectRef = useRef(onPartnerSelect);
  useEffect(() => {
    onPartnerSelectRef.current = onPartnerSelect;
  }, [onPartnerSelect]);
  useEffect(() => {
    if (openingDraft.partnerRosterId !== null) onPartnerSelectRef.current?.(openingDraft.partnerRosterId);
  }, [openingDraft]);

  // The URL is the source of truth while this tool is open (a new link, or Back). A change this
  // view made itself already matches the partner here, so only an outside change resets the side.
  const urlPartnerRef = useRef(initialPartnerRosterId);
  useEffect(() => {
    if (urlPartnerRef.current === initialPartnerRosterId) return;
    urlPartnerRef.current = initialPartnerRosterId;
    if (initialPartnerRosterId === theirRosterId) return;
    setTheirRosterId(initialPartnerRosterId);
    setGetIds([]);
  }, [initialPartnerRosterId, theirRosterId]);

  useEffect(() => {
    // No values loaded for this format: keep the trade rather than empty it.
    if (activeAssetById.size === 0) return;
    setGiveIds((ids) => ids.filter((id) => activeAssetById.has(id)));
    setGetIds((ids) => ids.filter((id) => activeAssetById.has(id)));
  }, [activeAssetById]);

  // League-adjusted mode only: drop selections that left a roster after a
  // same-league dashboard refresh. Market mode stays unrestricted.
  useEffect(() => {
    if (tradeMode !== "league") return;
    const idsFor = (team: TradeTeam | null | undefined) => new Set([
      ...(team?.players ?? []).map((player) => player.playerId),
      ...(team?.ownedPicks ?? []).map((pick) => pick.playerId),
    ]);
    setGiveIds((ids) => ids.filter((id) => idsFor(mine).has(id)));
    const partnerTeam = theirRosterId === null
      ? null
      : league.tradeTeams.find((team) => team.rosterId === theirRosterId && team.rosterId !== mine?.rosterId) ?? null;
    if (theirRosterId !== null && !partnerTeam) {
      setTheirRosterId(null);
      setGetIds([]);
      return;
    }
    if (!partnerTeam) return;
    setGetIds((ids) => ids.filter((id) => idsFor(partnerTeam).has(id)));
  }, [league.tradeTeams, mine, theirRosterId, tradeMode]);

  // An Undo toast can outlive this view (a tab switch inside the toast's lifetime), so undo reaches whichever calculator is open through liveTradeDrafts.
  const applyPatchRef = useRef<(patch: Partial<TradeDraft>) => void>(() => {});
  useEffect(() => {
    applyPatchRef.current = (patch) => {
      if (patch.partnerRosterId !== undefined) {
        setTheirRosterId(patch.partnerRosterId);
        onPartnerSelect?.(patch.partnerRosterId);
      }
      if (patch.giveIds) setGiveIds(patch.giveIds);
      if (patch.getIds) setGetIds(patch.getIds);
    };
  });
  useEffect(() => {
    const apply = (patch: Partial<TradeDraft>) => applyPatchRef.current(patch);
    liveTradeDrafts.set(draftKey, apply);
    return () => {
      if (liveTradeDrafts.get(draftKey) === apply) liveTradeDrafts.delete(draftKey);
      clearTradePlayerRemoveUndoToast();
    };
  }, [draftKey]);

  const addAsset = (id: string, side: "give" | "get") => {
    if (selectedIds.has(id)) return;
    if (side === "give") setGiveIds((ids) => [...ids, id]);
    else setGetIds((ids) => [...ids, id]);
  };
  const clearSide = (side: "give" | "get") => {
    const { next, removedIds } = clearTradeSide({ giveIds, getIds }, side);
    if (removedIds.length === 0) return;
    clearTradePlayerRemoveUndoToast();
    setGiveIds(next.giveIds);
    setGetIds(next.getIds);
    showUndoToast(side === "give" ? "Cleared the players you’d give" : "Cleared the players you’d get", () => {
      if (side === "give") setGiveIds([...removedIds]);
      else setGetIds([...removedIds]);
    });
  };
  const removeSidePlayer = (side: "give" | "get", id: string) => {
    const { next, removed } = removeTradePlayer(side === "give" ? giveIds : getIds, id);
    if (!removed) return;
    if (side === "give") setGiveIds(next);
    else setGetIds(next);
    showTradePlayerRemoveUndoToast({ side, removed }, (entry) => {
      const restore = (current: string[]) => restoreTradePlayer(current, entry.removed);
      if (entry.side === "give") setGiveIds(restore);
      else setGetIds(restore);
    });
  };
  const toggleLeagueAsset = (side: "give" | "get", id: string) => {
    const otherIds = side === "give" ? getIds : giveIds;
    if (otherIds.includes(id)) return;
    const setter = side === "give" ? setGiveIds : setGetIds;
    setter((ids) => ids.includes(id) ? ids.filter((row) => row !== id) : [...ids, id]);
  };
  /** Sets the partner and both sides at once, and keeps the URL's partner in step. */
  const applyDraft = (draft: TradeDraft) => {
    setTheirRosterId(draft.partnerRosterId);
    setGiveIds(draft.giveIds);
    setGetIds(draft.getIds);
    onPartnerSelect?.(draft.partnerRosterId);
  };
  // The other team's players only make sense with that team, so a new partner (or "Change") clears them; Undo brings both back.
  const changePartner = (rosterId: number | null) => {
    if (rosterId === theirRosterId) return;
    const previous = { partnerRosterId: theirRosterId, getIds };
    setTheirRosterId(rosterId);
    setGetIds([]);
    onPartnerSelect?.(rosterId);
    if (previous.getIds.length === 0) return;
    const previousName = league.tradeTeams.find((team) => team.rosterId === previous.partnerRosterId)?.teamName;
    showUndoToast(previousName ? `Cleared the players you’d get from ${previousName}` : "Cleared the players you’d get", () => {
      restoreTradeDraft(draftKey, previous);
    });
  };
  const loadIdea = (idea: TradeIdea) => {
    if (idea.partnerRosterId === null) return;
    const previous: TradeDraft = { partnerRosterId: theirRosterId, giveIds, getIds };
    clearTradePlayerRemoveUndoToast();
    applyDraft({
      partnerRosterId: idea.partnerRosterId,
      giveIds: idea.give.map((asset) => asset.playerId),
      getIds: idea.get.map((asset) => asset.playerId),
    });
    // Nothing was picked before, so there is nothing to bring back.
    if (previous.giveIds.length + previous.getIds.length === 0) return;
    showUndoToast("Trade idea loaded in place of your trade", () => {
      restoreTradeDraft(draftKey, previous);
    });
  };
  const marketReadinessHint = tradeReadinessHint("market", { hasPartner: false, giveCount: give.length, getCount: get.length });
  return (
    <section className="trade-view">
      <h2 className="sr-only">Trade</h2>
      <div className="trade-valuation-controls">
        <SegmentedControl
          value={tradeMode}
          options={[
            { value: "league", label: "League" },
            { value: "market", label: "Market" },
            { value: "history", label: "History" },
          ]}
          onChange={onTradeModeChange}
          label="Trade mode"
          className="trade-valuation-toggle trade-scope-toggle page-tab-control compact-control"
        />
        {tradeMode === "market" && isDynastyLeague ? (
          <SegmentedControl
            value={marketBasis}
            options={[
              { value: "dynasty", label: "Dynasty" },
              { value: "redraft", label: "Redraft" },
            ]}
            onChange={setMarketBasis}
            label="Market basis"
            className="compact-control"
          />
        ) : null}
      </div>

      <TradeAssistant leagueId={league.id} week={dashboard.week} enabled={tradeMode === "league"} onLoad={loadIdea} onAsk={onAsk} />

      {tradeMode === "history" ? (
        <TradeHistoryView dashboard={dashboard} league={league} />
      ) : tradeMode === "league" ? (
        mine ? (
          <LeagueAdjustedTrade
            mine={mine}
            partners={league.tradeTeams.filter((team) => team.rosterId !== mine.rosterId)}
            assetById={assetById}
            theirRosterId={partner?.rosterId ?? null}
            giveIds={giveIds}
            getIds={getIds}
            recordByRosterId={recordByRosterId}
            formatKey={league.seasonLongFormat.key}
            powerRankings={isDynastyLeague ? league.powerRankingsDynasty : league.powerRankingsSeasonLong}
            onPartnerChange={changePartner}
            onToggle={toggleLeagueAsset}
          />
        ) : <div className="empty-inline empty-stack"><strong>No roster available for this league.</strong></div>
      ) : (
        <>
          <div className="trade-columns">
            <TradeSide title="You give" assets={give} availableAssets={unrestrictedAssets} onAdd={(id) => addAsset(id, "give")} onRemove={(id) => removeSidePlayer("give", id)} onClear={() => clearSide("give")} onOpenPlayer={onOpenPlayer} />
            <TradeSide title="You get" assets={get} availableAssets={unrestrictedAssets} onAdd={(id) => addAsset(id, "get")} onRemove={(id) => removeSidePlayer("get", id)} onClear={() => clearSide("get")} onOpenPlayer={onOpenPlayer} />
          </div>
          {marketAssets.length === 0 ? <div className="empty-inline empty-stack"><strong>No trade values for this format.</strong><span>Choose another league to compare assets.</span></div> : null}
          <div className="trade-calculate-wrap">
            <Button type="button" className="w-full" disabled={marketReadinessHint !== null} aria-describedby={marketReadinessHint ? marketHintId : undefined} onClick={() => setIsResultOpen(true)}>Analyze trade</Button>
            {marketReadinessHint ? <span id={marketHintId} className="trade-readiness-hint">{marketReadinessHint}</span> : null}
          </div>
          {isResultOpen && give.length > 0 && get.length > 0 ? (
            <TradeValueDialog
              give={give}
              get={get}
              formatKey={marketFormatKey}
              marketAssets={marketAssets}
              viewerSide="give"
              onClose={() => setIsResultOpen(false)}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
