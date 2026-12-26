import type { UpcomingGame } from "../../../api/_lib/upcoming-schedule";
import { positionalSosRank, sosToneFromRank, type StrengthOfScheduleEntryLike } from "../shared";

/**
 * The player's next four games on the card, tinted soft or tough for his position
 * with the same tints as the matchup tag. A bye shows as BYE.
 */
export function ScheduleStrip({ games, position, sosEntry }: {
  games: readonly UpcomingGame[];
  position: string;
  sosEntry?: StrengthOfScheduleEntryLike;
}) {
  if (games.length === 0 || games.every((game) => !game.opponent)) return null;
  const toneOf = (game: UpcomingGame) => (game.opponent ? sosToneFromRank(positionalSosRank(sosEntry, game.opponent, position)) : "");
  // The key names only the tints this strip actually shows; a strip with no tinted game has none.
  const hasSoft = games.some((game) => toneOf(game) === " sos-soft");
  const hasTough = games.some((game) => toneOf(game) === " sos-tough");
  const hasKey = hasSoft || hasTough;
  return (
    <>
    <ol className={`schedule-strip${hasKey ? " has-key" : ""}`} aria-label="Next games">
      {games.map((game) => {
        const tone = toneOf(game);
        const quality = tone === " sos-soft" ? ", easy matchup" : tone === " sos-tough" ? ", tough matchup" : "";
        const label = game.opponent ? `${game.isAway ? "@" : ""}${game.opponent}` : "BYE";
        return (
          <li key={game.week} className={`schedule-strip-cell${tone}${game.opponent ? "" : " is-bye"}`} aria-label={`Week ${game.week}: ${game.opponent ? `${game.isAway ? "at" : "vs"} ${game.opponent}` : "bye"}${quality}`}>
            <span aria-hidden="true">Wk {game.week}</span>
            <strong aria-hidden="true">{label}</strong>
          </li>
        );
      })}
    </ol>
    {hasKey ? (
      // The cells already say easy or tough in their labels; this is the same key for the eye.
      <p className="schedule-strip-key" aria-hidden="true">
        <span>For a {position === "DEF" ? "DST" : position}:</span>
        {hasSoft ? <span><i className="sos-soft" />Easier matchup</span> : null}
        {hasTough ? <span><i className="sos-tough" />Tougher matchup</span> : null}
      </p>
    ) : null}
    </>
  );
}
