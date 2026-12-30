import { Dialog, DialogCloseButton, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { BetterPick, Hindsight, RookieHindsight } from "../../../api/_lib/draft-grade";
import type { SeasonScore } from "../../../api/_lib/draft-replay";
import { CardHero } from "../components/card-hero";
import { ChevronGlyph } from "../components/glyphs";

/** "Late QB · Early TE" that wraps after the dot, never before it. */
export const timingText = (timing: string) => timing.replace(" · ", "\u00A0· ");

/** `+5.8%`, `0.0%`: how far a lineup is above the drafted one. */
export const gapText = (gap: number) => `${gap > 0 ? "+" : ""}${gap.toFixed(1)}%`;

const record = ({ wins, losses, ties }: SeasonScore) => [wins, losses, ...(ties ? [ties] : [])].join("–");
const scoreText = (result: SeasonScore) => `${record(result)} · ${result.points.toLocaleString()} pts`;
const flipsText = (weeks: number[]) => weeks.length > 0 ? weeks.join(", ") : "—";

/** Raised summary at the top of Hindsight: lineup gains in numbers. Opens every strategy side by side. */
export function HindsightCard({ hindsight, onOpen }: { hindsight: Hindsight; onOpen: () => void }) {
  const replay = hindsight.replay;
  const items = replay ? [
    { label: "Actual", value: record(replay.actual) },
    { label: "As drafted", value: record(replay.drafted.pregame) },
    { label: "Revised", value: record(replay.revised.pregame) },
  ] : [
    { label: "Lineup gap", value: gapText(hindsight.gapToBest), valueTone: hindsight.gapToBest > 0 ? ("good" as const) : undefined },
    { label: "Swaps", value: `${hindsight.changes} of ${hindsight.of}` },
    { label: "Your strategy", value: gapText(hindsight.gapYours), valueTone: hindsight.gapYours > 0 ? ("good" as const) : undefined },
  ];
  return (
    <Card
      className="draft-grade hindsight-card gap-0 py-0 shadow-sm"
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      onClick={onOpen}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); } }}
    >
      <span className="hindsight-chevron"><ChevronGlyph /></span>
      <CardHero ariaLabel="Hindsight" items={items} />
      {hindsight.biggestSwap ? (
        <div className="hindsight-swap">
          <div>
            <b>Biggest swap</b>
            <span>{hindsight.biggestSwap.from} for {hindsight.biggestSwap.to.name}</span>
          </div>
          <em>+{hindsight.biggestSwap.gain.toLocaleString()}</em>
        </div>
      ) : null}
    </Card>
  );
}

/** Raised summary at the top of Hindsight for a rookie draft: dynasty value left against each pick. No sheet: the per-pick table below the card carries the whole replay. */
export function RookieHindsightCard({ rookie }: { rookie: RookieHindsight }) {
  const items = [
    { label: "Value left", value: gapText(rookie.valueGainPct) },
    { label: "Better picks", value: `${rookie.changes} of ${rookie.of}` },
  ];
  return (
    <Card className="draft-grade hindsight-card gap-0 py-0 shadow-sm">
      <CardHero ariaLabel="Hindsight" items={items} />
      {rookie.biggestMiss ? (
        <div className="hindsight-swap">
          <div>
            <b>Biggest miss</b>
            <span>{rookie.biggestMiss.from} for {rookie.biggestMiss.to.name}</span>
          </div>
          <em>+{rookie.biggestMiss.gain.toLocaleString()}</em>
        </div>
      ) : null}
    </Card>
  );
}

type Entry = { playerId: string; pickNo: number };

/** Every strategy side by side: the user's picks down the side, each strategy's replacement across the top. */
export function HindsightSheet({ open, onOpenChange, hindsight, entries, nameOf, secondaryOf }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hindsight: Hindsight;
  entries: readonly Entry[];
  nameOf: (playerId: string) => { name: string; secondary: string | null } | undefined;
  secondaryOf: (position: string, team: string | null) => string | null;
}) {
  const replay = hindsight.replay;
  const cell = (swap: BetterPick | undefined) => {
    if (!swap) return <span className="hindsight-none">—</span>;
    const secondary = secondaryOf(swap.position, swap.team);
    return <><strong>{swap.name}</strong>{secondary ? <small>{secondary}</small> : null}</>;
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="hindsight-sheet"
        onCloseAutoFocus={(event) => {
          // The sheet opens from the summary card, so put focus back on it rather than on the page.
          event.preventDefault();
          document.querySelector<HTMLElement>(".hindsight-card")?.focus();
        }}
      >
        <div className="hindsight-sheet-head">
          <DialogTitle>All strategies</DialogTitle>
          <DialogDescription className="sr-only">{replay ? "Head-to-head results and pick changes for each strategy." : "Who each strategy would have taken at each of your picks, on today’s values."}</DialogDescription>
        </div>
        <DialogCloseButton />
        <div className="hindsight-scroll" tabIndex={0} role="region" aria-label="All strategies, scrolls sideways">
          <table className="hindsight-table">
            <thead>
              <tr>
                <th scope="col" className="is-pick">{replay ? "Head-to-head" : "Your pick"}</th>
                {replay ? <>
                  <th scope="col">Actual</th>
                  <th scope="col">As drafted</th>
                </> : null}
                {hindsight.plans.map((plan) => (
                  <th scope="col" key={`${plan.name}-${plan.timing}`} className={`${plan.best ? "is-best " : ""}${plan.yours ? "is-yours " : ""}${plan.gap === null ? "is-off" : ""}`}>
                    <b>{plan.name}</b>
                    <span className="hindsight-timing">{timingText(plan.timing)}</span>
                    {plan.gap === null || !replay ? <em>{plan.gap === null ? "Unavailable" : gapText(plan.gap)}</em> : null}
                    {plan.best || plan.yours ? <Badge variant="secondary" size="compact" className="status-badge">{[plan.best ? "Best" : null, plan.yours ? (replay ? "Pick execution" : "Yours") : null].filter(Boolean).join(" · ")}</Badge> : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {replay ? <>
                <tr>
                  <th scope="row" className="is-pick">Pregame lineup</th>
                  <td>{scoreText(replay.actual)}</td>
                  <td>{scoreText(replay.drafted.pregame)}</td>
                  {hindsight.plans.map((plan) => <td key={`${plan.name}-${plan.timing}`}>{plan.replay ? scoreText(plan.replay.pregame) : "—"}</td>)}
                </tr>
                <tr>
                  <th scope="row" className="is-pick">Best reasonable lineup</th>
                  <td>—</td>
                  <td>{scoreText(replay.drafted.best)}</td>
                  {hindsight.plans.map((plan) => <td key={`${plan.name}-${plan.timing}`}>{plan.replay ? scoreText(plan.replay.best) : "—"}</td>)}
                </tr>
                <tr>
                  <th scope="row" className="is-pick">Pregame flipped weeks</th>
                  <td>—</td><td>—</td>
                  {hindsight.plans.map((plan) => <td key={`${plan.name}-${plan.timing}`}>{plan.replay ? flipsText(plan.replay.flips) : "—"}</td>)}
                </tr>
                <tr>
                  <th scope="row" className="is-pick">Hindsight flipped weeks</th>
                  <td>—</td><td>—</td>
                  {hindsight.plans.map((plan) => <td key={`${plan.name}-${plan.timing}`}>{plan.replay ? flipsText(plan.replay.bestFlips) : "—"}</td>)}
                </tr>
              </> : null}
              {entries.map((entry) => {
                const own = nameOf(entry.playerId);
                return (
                  <tr key={entry.playerId}>
                    <th scope="row" className="is-pick">
                      <strong>{own?.name}</strong>
                      <small>{[`Pick ${entry.pickNo}`, own?.secondary].filter(Boolean).join(" · ")}</small>
                    </th>
                    {replay ? <><td>—</td><td>—</td></> : null}
                    {hindsight.plans.map((plan) => (
                      <td key={`${plan.name}-${plan.timing}`} className={plan.gap === null ? "is-off" : undefined}>{cell(plan.swaps[entry.playerId])}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}
