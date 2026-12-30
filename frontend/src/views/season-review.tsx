import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { SelectField } from "@/components/ui/select";
import type { BracketPath, ReviewPickup, ReviewPlayer, ReviewWeek, SeasonReview as SeasonReviewData, StandingsLine } from "../../../api/_lib/season-review";
import { api } from "../api";
import { CardHero } from "../components/card-hero";
import { ChevronGlyph } from "../components/glyphs";
import { EmptyState, LoadingBlock } from "../components/state-blocks";
import { formatWhole } from "../lib/format-number";
import { ordinal, recordLabel } from "../projected-standings-view";
import { SectionError } from "../section-error";
import { CAUSE_LABELS, medianLabel, missingWeeksLabel, onePoint, pickupSource, roundLabel, seedClassLabel, signedPoints, verdictCounts, verdictHeadline, weeksLabel } from "./season-review-view";

type View = "review" | "hindsight";

/**
 * The season looked back on for one team (League → Projected → Review / Hindsight).
 * Both views read one request: Review lists the weeks and the reasonable lineup
 * calls that would have scored more; Hindsight shows where those calls leave the
 * standings and the playoff bracket.
 */
export function SeasonReview({ leagueId, queryKey, view, rosterId, onRosterChange }: {
  leagueId: string;
  queryKey: readonly unknown[];
  view: View;
  /** Null is the viewer's own team. */
  rosterId: number | null;
  onRosterChange: (rosterId: number | null) => void;
}) {
  const query = useQuery({
    queryKey: [...queryKey, rosterId ?? "mine"],
    queryFn: () => api.getSeasonReview({ leagueId, rosterId: rosterId ?? undefined }),
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  if (query.isPending) return <LoadingBlock label="Loading season review…" />;
  if (query.isError || !query.data) {
    return <SectionError title="Season review didn’t load." onRetry={() => { void query.refetch(); }} retrying={query.isFetching} />;
  }
  const review = query.data;
  const mine = review.teams.find((team) => team.isUser)?.rosterId ?? null;

  return (
    <section className="power-view proj-view review-view">
      <div className="review-toolbar">
        <SelectField
          label="Team"
          value={String(review.rosterId)}
          onChange={(event) => {
            const next = Number(event.target.value);
            onRosterChange(next === mine ? null : next);
          }}
        >
          {review.teams.map((team) => <option key={team.rosterId} value={team.rosterId}>{team.teamName}</option>)}
        </SelectField>
      </div>
      {review.weeks.length === 0
        ? <EmptyState title="No weeks to review yet" detail="The review starts once a week has been played." />
        : view === "review" ? <ReviewWeeks review={review} /> : <Hindsight review={review} />}
      {review.missingWeeks.length > 0 ? (
        <SectionError compact title={`${missingWeeksLabel(review.missingWeeks)} didn’t load.`} onRetry={() => { void query.refetch(); }} retrying={query.isFetching} />
      ) : null}
    </section>
  );
}

function ReviewWeeks({ review }: { review: SeasonReviewData }) {
  const { verdict, totals } = review;
  const causes = (Object.keys(CAUSE_LABELS) as Array<keyof typeof CAUSE_LABELS>).filter((cause) => totals.causes[cause] > 0);
  return (
    <>
      <Card className="proj-hero gap-0 py-0 shadow-sm">
        <div className="proj-finish">
          <h2>{verdictHeadline(verdict.label)}</h2>
          <span className="review-verdict-count">{verdictCounts(verdict)}</span>
        </div>
        {causes.length > 0 ? (
          <ul className="review-causes" aria-label="Losses by cause">
            {causes.map((cause) => (
              <li key={cause}><Badge variant={cause === "fixable" || cause === "pickup" ? "warning" : "secondary"} className="status-badge">{CAUSE_LABELS[cause]} {totals.causes[cause]}</Badge></li>
            ))}
          </ul>
        ) : null}
        <CardHero
          ariaLabel="Lineup calls"
          items={[
            { label: "Left on bench", value: formatWhole(totals.startSitLeft), sub: "pts" },
            { label: "Left on waivers", value: formatWhole(totals.pickupsLeft), sub: "pts" },
            { label: "Wins left", value: String(totals.winsLeft) },
          ]}
        />
        <CardHero
          ariaLabel="Against projection"
          items={[
            { label: "All-play", value: recordLabel(totals.allPlay), sub: `Actual ${recordLabel(review.outcome.actual)}` },
            { label: "Starters vs proj.", value: signedPoints(totals.lineupVsProjection) },
            { label: "In losses", value: signedPoints(totals.lineupVsProjectionInLosses), valueTone: totals.lineupVsProjectionInLosses < 0 ? "bad" : undefined },
          ]}
        />
      </Card>

      <WaiverHistory weeks={review.weeks} />
      <section className="power-table-section" aria-labelledby="review-weeks-heading">
        <div className="section-heading power-section-heading">
          <h2 id="review-weeks-heading">Weeks</h2>
        </div>
        <div className="power-table review-weeks">
          <div className="power-row review-week review-head" aria-hidden="true">
            <span>Wk</span>
            <span>Opponent</span>
            <span>Score</span>
            <span>Best</span>
            <span />
          </div>
          {review.weeks.map((week) => <WeekRow key={week.week} week={week} />)}
        </div>
      </section>
    </>
  );
}

function resultMark(result: ReviewWeek["result"]) {
  if (!result) return null;
  return <b className={`review-result is-${result.toLowerCase()}`}>{result}</b>;
}

function WaiverHistory({ weeks }: { weeks: ReviewWeek[] }) {
  const adds = weeks.flatMap(({ week, pickup }) => pickup ? [{ week, pickup }] : []);
  if (!adds.length) return null;
  return (
    <section className="power-table-section" aria-labelledby="review-adds">
      <div className="section-heading power-section-heading">
        <h2 id="review-adds">Missed pickups</h2>
      </div>
      <div className="power-table review-adds">
        <table className="review-moves" aria-labelledby="review-adds">
          <thead>
            <tr><th scope="col">Wk</th><th scope="col">Add</th><th scope="col">Drop</th><th scope="col">Net pts</th></tr>
          </thead>
          <tbody>
            {adds.map(({ week, pickup }) => (
              <tr key={week}>
                <td>{week}</td>
                <td>
                  <strong>{pickup.add.name}</strong>
                  <span>{pickup.bid === null ? pickupSource(pickup) : `$${pickup.bid + 1} bid · $${pickup.budgetLeft} left before bid`}</span>
                  <span className="review-pickup-source">Proj {onePoint(pickup.add.projected ?? 0)}</span>
                </td>
                <td>
                  <strong>{pickup.drop?.name ?? "Open spot"}</strong>
                  {pickup.dropPointsLost ? <span>{signedPoints(-pickup.dropPointsLost)} pts</span> : null}
                </td>
                <td className={pickup.gain < 0 ? "is-loss" : undefined}>
                  {signedPoints(pickup.gain)}
                  <span className="review-pickup-source">{pickup.starts?.length} {pickup.starts?.length === 1 ? "start" : "starts"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function WeekRow({ week }: { week: ReviewWeek }) {
  const flipped = week.result !== week.pickupResult;
  const hasDetail = week.moves.length > 0 || week.letdowns.length > 0 || week.pickup !== null || week.streaming.length > 0 || !!week.retainedStarts?.length || !!week.dropLosses?.length;
  const summary = (
    <>
      <strong className="power-rank">{week.week}</strong>
      <div className="power-team review-opponent">
        <strong>{week.opponentName ?? "No game"}</strong>
        <span className="review-tags">
          {week.stage !== "regular" ? <Badge variant="outline" className="status-badge">{week.stage === "playoff" ? "Playoff" : "Consolation"}</Badge> : null}
          {week.cause ? <Badge variant={week.cause === "fixable" || week.cause === "pickup" ? "warning" : "secondary"} className="status-badge">{CAUSE_LABELS[week.cause]}</Badge> : null}
          {week.medianResult ? <Badge variant={week.medianCause === "fixable" || week.medianCause === "pickup" ? "warning" : "secondary"} className="status-badge">{medianLabel(week.medianResult, week.medianCause)}</Badge> : null}
          {week.pivotal ? <Badge variant="accent" className="status-badge">{week.pivotal === "bye" ? "Cost a bye" : "Cost a playoff spot"}</Badge> : null}
        </span>
      </div>
      <div className="review-score">
        <strong>{resultMark(week.result)} {onePoint(week.points)}</strong>
        <span>{week.opponentPoints === null ? "" : onePoint(week.opponentPoints)}</span>
      </div>
      <div className="review-score">
        <strong>{week.pickupPoints !== week.points ? <>{flipped ? resultMark(week.pickupResult) : null} {onePoint(week.pickupPoints)}</> : "—"}</strong>
        <span>{week.pickupPoints !== week.points ? signedPoints(week.pickupPoints - week.points) : ""}</span>
      </div>
    </>
  );
  if (!hasDetail) {
    return <div className="power-row review-week" role="group" aria-label={`Week ${week.week}`}>{summary}<span /></div>;
  }
  return (
    <details className="review-week-item">
      <summary className="power-row review-week">
        {summary}
        <span className="review-chevron"><ChevronGlyph /></span>
      </summary>
      <div className="review-detail">
        {week.moves.length > 0 ? (
          <table className="review-moves">
            <caption className="sr-only">Lineup calls that would have scored more in week {week.week}</caption>
            <thead>
              <tr><th scope="col">Sit</th><th scope="col">Start</th><th scope="col">Gain</th></tr>
            </thead>
            <tbody>
              {week.moves.map((move) => (
                <tr key={`${move.sit.playerId}-${move.start.playerId}`}>
                  <td><PlayerLine player={move.sit} inactive={move.kind === "inactive"} /></td>
                  <td><PlayerLine player={move.start} /></td>
                  <td>{signedPoints(move.gain)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {week.pickup || week.retainedStarts?.length || week.dropLosses?.length ? (
          <table className="review-moves">
            <thead>
              <tr><th scope="col">Waivers</th><th scope="col">Player</th><th scope="col">Pts</th></tr>
            </thead>
            <tbody>
              {week.pickup ? (
                <tr>
                  <td>Added</td>
                  <td><strong>{week.pickup.add.name}</strong><span>{pickupSource(week.pickup)}</span></td>
                  <td>{signedPoints(week.pickup.starts?.find((start) => start.week === week.week)?.gain ?? 0)}</td>
                </tr>
              ) : null}
              {week.retainedStarts?.map(({ player, acquiredWeek, gain }) => (
                <tr key={player.playerId}>
                  <td>Wk {acquiredWeek} add</td><td><PlayerLine player={player} /></td><td>{signedPoints(gain)}</td>
                </tr>
              ))}
              {week.dropLosses?.map(({ name, points }) => (
                <tr key={name}><td>Dropped</td><td><strong>{name}</strong></td><td>{signedPoints(-points)}</td></tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {week.streaming.length > 0 ? <PickupTable caption={`Kicker and defense pickups in week ${week.week}, not counted`} head="Streaming, not counted" pickups={week.streaming} /> : null}
        {week.letdowns.length > 0 ? (
          <table className="review-moves">
            <caption className="sr-only">Top starters well under their projection in week {week.week}</caption>
            <thead>
              <tr><th scope="col">Under projection</th><th scope="col">Proj</th><th scope="col">Scored</th></tr>
            </thead>
            <tbody>
              {week.letdowns.map((player) => (
                <tr key={player.playerId}>
                  <td><strong>{player.name}</strong></td>
                  <td>{player.projected === null ? "—" : onePoint(player.projected)}</td>
                  <td>{onePoint(player.points)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </details>
  );
}

function PickupTable({ caption, head, pickups }: { caption: string; head: string; pickups: readonly ReviewPickup[] }) {
  return (
    <table className="review-moves">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr><th scope="col">{head}</th><th scope="col">Over</th><th scope="col">Gain</th></tr>
      </thead>
      <tbody>
        {pickups.map((pickup) => (
          <tr key={pickup.add.playerId}>
            <td><PlayerLine player={pickup.add} /><span className="review-pickup-source">{pickupSource(pickup)}</span></td>
            <td><PlayerLine player={pickup.over} /></td>
            <td>{signedPoints(pickup.gain)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PlayerLine({ player, inactive = false }: { player: ReviewPlayer; inactive?: boolean }) {
  return (
    <>
      <strong>{player.name}</strong>
      <span>{onePoint(player.points)} · {inactive || player.projected === null ? "no proj" : `proj ${onePoint(player.projected)}`}</span>
    </>
  );
}

/** Rows shown where there is no playoff cut to stop at. */
const STANDINGS_SHOWN = 6;

function classVariant(seedClass: StandingsLine["seedClass"]): "positive" | "secondary" {
  return seedClass === "out" ? "secondary" : "positive";
}

function Hindsight({ review }: { review: SeasonReviewData }) {
  const { actual, corrected, correctedStandings, actualBracket, correctedBracket } = review.outcome;
  const rounds = actualBracket?.rounds ?? correctedBracket?.rounds ?? 0;
  // A division league seeds by division, which is not modelled: show the record and rank, never in / out / bye.
  const classKnown = review.outcome.bracketReason !== "divisions";
  const cut = classKnown ? correctedStandings.filter((row) => row.seedClass !== "out").length : 0;
  // The teams that matter to the question: the playoff field, and the picked team wherever it finished.
  const fieldSize = cut > 0 ? cut : Math.min(STANDINGS_SHOWN, correctedStandings.length);
  const shown = correctedStandings.filter((row, index) => index < fieldSize || row.isPicked);
  const place = (line: typeof actual) => (classKnown ? `${ordinal(line.seed)} · ${seedClassLabel(line.seedClass)}` : undefined);
  return (
    <>
      <Card className="proj-hero gap-0 py-0 shadow-sm">
        <div className="proj-finish">
          <h2>{classKnown ? `${recordLabel(corrected)} · ${ordinal(corrected.seed)}` : recordLabel(corrected)}</h2>
          {classKnown ? <Badge variant={classVariant(corrected.seedClass)} size="compact" className="status-badge">{seedClassLabel(corrected.seedClass)}</Badge> : null}
        </div>
        <CardHero
          ariaLabel="Season as played and with the best reasonable calls"
          items={[
            { label: "As played", value: recordLabel(actual), sub: place(actual) },
            { label: "Best calls", value: recordLabel(corrected), sub: place(corrected) },
            { label: "Points", value: formatWhole(corrected.pointsFor), sub: signedPoints(corrected.pointsFor - actual.pointsFor) },
          ]}
        />
      </Card>

      {actualBracket && correctedBracket && rounds > 0 ? (
        <section className="power-table-section" aria-label="Playoff path">
          <div className="power-table" role="table" aria-label="Playoff path as played and with the best calls">
            <div className="power-row review-path proj-head" role="row">
              <span role="columnheader">Round</span>
              <span role="columnheader">As played</span>
              <span role="columnheader">Best calls</span>
            </div>
            {Array.from({ length: rounds }, (_, index) => index + 1).map((round) => (
              <div key={round} className="power-row review-path" role="row">
                <div className="power-team" role="cell">
                  <strong>{roundLabel(round, rounds)}</strong>
                  <span>{weeksLabel(pathWeeks(round, actualBracket, correctedBracket))}</span>
                </div>
                <PathCell path={actualBracket} round={round} />
                <PathCell path={correctedBracket} round={round} />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="power-table-section" aria-labelledby="review-standings-heading">
        <div className="section-heading power-section-heading">
          <h2 id="review-standings-heading">{cut > 0 ? "Playoff field" : "Standings"}</h2>
        </div>
        <div className="power-table" role="table" aria-labelledby="review-standings-heading">
          <div className="power-row proj-row review-standing proj-head" role="row">
            <span role="columnheader">{classKnown ? "Seed" : "Rank"}</span>
            <span role="columnheader">Team</span>
            <span role="columnheader">Record</span>
            <span role="columnheader">Points</span>
          </div>
          {shown.map((row) => (
            <div key={row.rosterId}>
              {cut > 0 && row.seed > cut ? <div className="proj-cut" role="separator" aria-label="Playoff cut">Playoff cut</div> : null}
              <div className={`power-row proj-row review-standing${row.isPicked ? " is-user" : ""}`} role="row">
                <strong className="power-rank" role="cell">{row.seed}</strong>
                <div className="power-team" role="cell"><strong>{row.teamName}</strong></div>
                <div className="power-total" role="cell"><strong>{recordLabel(row)}</strong></div>
                <div className="power-total" role="cell"><strong>{formatWhole(row.pointsFor)}</strong></div>
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/** The weeks a round is played in, read from whichever path has a game in it. */
function pathWeeks(round: number, ...paths: BracketPath[]): number[] {
  return paths.flatMap((path) => path.games.filter((game) => game.round === round)).at(0)?.weeks ?? [];
}

/** One team's game in one round: the opponent, then the result and score. */
function PathCell({ path, round }: { path: BracketPath; round: number }) {
  const game = path.games.find((item) => item.round === round);
  if (!game) {
    const first = path.games[0]?.round ?? Number.POSITIVE_INFINITY;
    const label = !path.madePlayoffs ? (round === 1 ? "Missed playoffs" : "—") : path.bye && round < first ? "Bye" : "—";
    return <div className="power-team" role="cell"><strong>{label}</strong></div>;
  }
  return (
    <div className="power-team" role="cell">
      <strong>{game.opponentName ?? "To be decided"}</strong>
      <span>
        {game.result === "pending" ? "Not played yet" : <>{resultMark(game.result)} {game.points === null ? "" : onePoint(game.points)}–{game.opponentPoints === null ? "" : onePoint(game.opponentPoints)}</>}
        {path.champion && round === path.rounds ? " · Champion" : ""}
      </span>
    </div>
  );
}
