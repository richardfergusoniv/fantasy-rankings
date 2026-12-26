import { useEffect, useId, useState } from "react";
import { dataAgeLabel, refreshAnnouncement, refreshFailureMessage, updatedAgoLabel, type RefreshOutcome } from "../dashboard-freshness";
import { RefreshIcon } from "../section-error";

/**
 * The clock for "Updated 3m ago": re-read every half minute, and at once when
 * the tab comes back to the front (a background tab's timers are slowed), so
 * the age moves on by itself without fetching anything.
 */
function useFreshnessClock(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return nowMs;
}

/** "Updated 3m ago" under the week label. Narrow phones keep only "3m ago" (see shell.css). */
export function DataAge({ asOf }: { asOf: string }) {
  const nowMs = useFreshnessClock();
  const age = dataAgeLabel(asOf, nowMs);
  if (!age) return null;
  return <span className="data-age"><span className="data-age-prefix">Updated </span>{age}</span>;
}

/**
 * The header refresh button. While a refresh runs it stays focusable
 * (aria-disabled, not disabled, so keyboard focus is not dropped) and reports
 * aria-busy; the data's age is its tooltip and its description.
 */
export function RefreshButton({ onRefresh, refreshing, label, asOf }: {
  onRefresh: () => void;
  refreshing: boolean;
  label: string;
  /** When the data this button refreshes was built; omit when it is not known. */
  asOf?: string | null;
}) {
  const descriptionId = useId();
  const nowMs = useFreshnessClock();
  const updated = asOf ? updatedAgoLabel(asOf, nowMs) : null;
  return (
    <>
      <button
        type="button"
        className="refresh-button"
        onClick={() => { if (!refreshing) onRefresh(); }}
        aria-disabled={refreshing || undefined}
        aria-busy={refreshing || undefined}
        aria-label={label}
        aria-describedby={updated ? descriptionId : undefined}
        title={updated ?? undefined}
      >
        <RefreshIcon spinning={refreshing} />
      </button>
      {updated ? <span id={descriptionId} hidden>{updated}</span> : null}
    </>
  );
}

/**
 * Where a refresh reports back. Always mounted, so screen readers hear
 * "Refreshing…" and then "Updated 3:42 PM"; a failure is the one result that
 * also shows, since the page otherwise looks exactly as it did before.
 */
export function RefreshStatus({ refreshing, outcome, asOf }: { refreshing: boolean; outcome: RefreshOutcome; asOf: string | null }) {
  const nowMs = Date.now();
  const failed = !refreshing && outcome?.status === "failed";
  return (
    <div className="refresh-status" role="status">
      {failed
        ? <p className="data-notes resync-note">{refreshFailureMessage({ online: outcome.online, asOf, nowMs })}</p>
        : <span className="sr-only">{refreshAnnouncement({ refreshing, outcome, asOf, nowMs })}</span>}
    </div>
  );
}
