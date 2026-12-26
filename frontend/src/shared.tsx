import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { formatPoints } from "./lib/format-number";
import { MoveTriangle } from "./components/glyphs";

export function ModalPortal({ children }: { children: ReactNode }) {
  return createPortal(children, document.body);
}

export function SkipLink({ href = "#main-content", children = "Skip to content" }: { href?: string; children?: string }) {
  return <a className="skip-link" href={href}>{children}</a>;
}

const dialogFocusableSelector = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function useDialogFocusTrap(dialogRef: RefObject<HTMLElement | null>, onClose: () => void, enabled = true) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!enabled) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(dialogFocusableSelector)).filter((element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");
    const first = focusable()[0] ?? dialog;
    first.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const controls = focusable();
      if (controls.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const firstControl = controls[0];
      const lastControl = controls[controls.length - 1];
      if (!firstControl || !lastControl) return;
      if (event.shiftKey && (document.activeElement === firstControl || !dialog.contains(document.activeElement))) {
        event.preventDefault();
        lastControl.focus();
      } else if (!event.shiftKey && document.activeElement === lastControl) {
        event.preventDefault();
        firstControl.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [dialogRef, enabled]);
}

export type SegmentOption<T extends string> = { value: T; label: string; ariaLabel?: string; disabled?: boolean };

export type SegmentThumbGeometry = { left: number; width: number };

/**
 * Thumb box for the active button, taken from the button itself. Tracks are
 * not always equal (a fit-content control sizes each track to its label), so
 * deriving the thumb from the option count lets its edge cover a label.
 */
export function segmentThumbGeometry(
  button: { offsetLeft: number; offsetWidth: number } | null | undefined,
): SegmentThumbGeometry | null {
  if (!button || !Number.isFinite(button.offsetLeft) || !Number.isFinite(button.offsetWidth) || button.offsetWidth <= 0) return null;
  return { left: button.offsetLeft, width: button.offsetWidth };
}

/** Identity of the option set: values, labels and disabled state, in order. */
export function segmentOptionsSignature<T extends string>(options: ReadonlyArray<SegmentOption<T>>): string {
  return JSON.stringify(options.map((option) => [option.value, option.label, option.disabled === true]));
}

/**
 * The thumb slides only when the value changes inside the same option set.
 * A new option set (or the first measure) snaps, so the thumb never travels
 * across labels that just moved, appeared or became disabled.
 */
export function segmentThumbShouldSnap(previousSignature: string | null, nextSignature: string): boolean {
  return previousSignature === null || previousSignature !== nextSignature;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  className = "",
}: {
  value: T;
  options: Array<SegmentOption<T>>;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  const activeIndex = options.findIndex((option) => option.value === value);
  const signature = segmentOptionsSignature(options);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [thumb, setThumb] = useState<SegmentThumbGeometry | null>(null);
  const thumbRef = useRef<SegmentThumbGeometry | null>(null);
  const [snapThumb, setSnapThumb] = useState(true);
  const previousSignatureRef = useRef<string | null>(null);
  const snapFrameRef = useRef<number | null>(null);

  const scheduleSnapRelease = useCallback(() => {
    if (snapFrameRef.current !== null) cancelAnimationFrame(snapFrameRef.current);
    snapFrameRef.current = requestAnimationFrame(() => {
      snapFrameRef.current = null;
      setSnapThumb(false);
    });
  }, []);

  const measureThumb = useCallback((snap: boolean) => {
    const geometry = segmentThumbGeometry(activeIndex >= 0 ? buttonRefs.current[activeIndex] : null);
    const current = thumbRef.current;
    if (geometry?.left === current?.left && geometry?.width === current?.width) return;
    thumbRef.current = geometry;
    if (snap) {
      setSnapThumb(true);
      scheduleSnapRelease();
    } else {
      setSnapThumb(false);
    }
    setThumb(geometry);
  }, [activeIndex, scheduleSnapRelease]);

  useLayoutEffect(() => {
    const snap = segmentThumbShouldSnap(previousSignatureRef.current, signature);
    previousSignatureRef.current = signature;
    measureThumb(snap);
  }, [measureThumb, signature, value]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    // A resize moves or resizes tracks without a value change, so the thumb
    // re-measures and snaps instead of lagging behind the buttons.
    const observer = new ResizeObserver(() => measureThumb(true));
    observer.observe(container);
    for (const button of buttonRefs.current) {
      if (button) observer.observe(button);
    }
    return () => observer.disconnect();
  }, [measureThumb, signature]);

  useEffect(() => () => {
    if (snapFrameRef.current !== null) cancelAnimationFrame(snapFrameRef.current);
  }, []);

  const style = { "--segment-count": options.length } as CSSProperties;
  const thumbStyle: CSSProperties | undefined = thumb ? { left: thumb.left, width: thumb.width } : undefined;

  return (
    <div
      ref={containerRef}
      className={`segmented-control${activeIndex < 0 || !thumb ? " no-active" : ""}${snapThumb ? " thumb-snap" : ""} ${className}`.trim()}
      role="group"
      aria-label={label}
      style={style}
    >
      <span className="segment-thumb" aria-hidden="true" style={thumbStyle} />
      {options.map((option, index) => (
        <button
          key={option.value}
          ref={(button) => { buttonRefs.current[index] = button; }}
          type="button"
          className={value === option.value ? "active" : ""}
          onClick={() => { if (!option.disabled) onChange(option.value); }}
          aria-pressed={value === option.value}
          aria-label={option.ariaLabel}
          disabled={option.disabled}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function shortLeagueName(name: string): string {
  return name
    .replace("Tits Out for The Ladz XII (TWELVE😤)", "Ladz XII")
    .replace("C2C. The real superconference", "C2C Superconference")
    .replace("Hoe Ass Dynasty League", "Hoe Ass Dynasty");
}

export function points(value: number | null): string {
  return formatPoints(value);
}

/** While a player sheet drag is active, the page behind it is inert and text selection is off. */
export function setPlayerSheetDragLock(active: boolean): void {
  const root = document.getElementById("root");
  if (active) {
    root?.setAttribute("inert", "");
    document.documentElement.classList.add("is-sheet-dragging");
    return;
  }
  root?.removeAttribute("inert");
  document.documentElement.classList.remove("is-sheet-dragging");
}

export type SosPosition = "QB" | "RB" | "WR" | "TE";
export const SOS_POSITIONS: readonly SosPosition[] = ["QB", "RB", "WR", "TE"];
export type StrengthOfScheduleEntryLike = {
  table: Record<string, Partial<Record<SosPosition, { rank: number }>>>;
};

/** Fantasy SOS soft (1–10) / tough (23–32) tone class for a rank. */
export function sosToneFromRank(rank: number | null | undefined): "" | " sos-soft" | " sos-tough" {
  if (typeof rank !== "number") return "";
  if (rank <= 10) return " sos-soft";
  if (rank >= 23) return " sos-tough";
  return "";
}

/** Rank text class. Lower ranks are better, using the same soft/tough cutoff as matchup tags. */
export function rankToneClassName(rank: number | null | undefined): string {
  return `rank-tone${sosToneFromRank(rank)}`;
}

/**
 * 1-based rank of `value` among `values`. Rank 1 is best.
 * Ties share the best rank, matching `pfnRankForRow`.
 */
export function rankAmong(values: readonly number[], value: number | null | undefined, higherIsBetter = true): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const ranked = values.filter((candidate) => Number.isFinite(candidate));
  if (ranked.length === 0) return null;
  const sorted = [...ranked].sort((a, b) => higherIsBetter ? b - a : a - b);
  const index = sorted.findIndex((candidate) => candidate === value);
  return index < 0 ? null : index + 1;
}

/** League rank of one value. Fewer than two finite values stays unranked. */
export function leagueRank(values: readonly number[], value: number | null, higherIsBetter = true): number | null {
  if (values.filter((candidate) => Number.isFinite(candidate)).length < 2) return null;
  return rankAmong(values, value, higherIsBetter);
}

/**
 * Rank `value` against peer rates, including it when it is not already in the set.
 * Ties share the best rank. Fewer than two comparable values stays unranked.
 * Unlike `rankAmong`, a displayed rate can rank even when it is not an exact peer member.
 */
export function rankAgainst(values: readonly number[], value: number | null | undefined, higherIsBetter = true): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const peers = values.filter((candidate) => Number.isFinite(candidate));
  const comparable = peers.includes(value) ? peers : [...peers, value];
  if (comparable.length < 2) return null;
  const better = comparable.filter((candidate) => higherIsBetter ? candidate > value : candidate < value).length;
  return better + 1;
}

/** Positional fantasy SOS rank for an opponent defense vs a skill position. */
export function positionalSosRank(
  entry: StrengthOfScheduleEntryLike | undefined,
  opponent: string | null | undefined,
  position: string,
): number | null {
  if (!entry || !opponent || !(SOS_POSITIONS as readonly string[]).includes(position)) return null;
  const rank = entry.table[opponent]?.[position as SosPosition]?.rank;
  return typeof rank === "number" ? rank : null;
}

/** All four positional fantasy SOS ranks for one NFL team (as the defending side). */
export function fantasySosRanksForTeam(
  entry: StrengthOfScheduleEntryLike | undefined,
  team: string | null | undefined,
): Record<SosPosition, number | null> {
  const empty: Record<SosPosition, number | null> = { QB: null, RB: null, WR: null, TE: null };
  if (!entry || !team) return empty;
  const row = entry.table[team];
  if (!row) return empty;
  return {
    QB: typeof row.QB?.rank === "number" ? row.QB.rank : null,
    RB: typeof row.RB?.rank === "number" ? row.RB.rank : null,
    WR: typeof row.WR?.rank === "number" ? row.WR.rank : null,
    TE: typeof row.TE?.rank === "number" ? row.TE.rank : null,
  };
}

function matchupTone(entry: StrengthOfScheduleEntryLike | undefined, opponent: string | null, position: string): "" | " sos-soft" | " sos-tough" {
  return sosToneFromRank(positionalSosRank(entry, opponent, position));
}

/** Compact positional SOS rank chip (e.g. RB · #7) with soft/tough tone. */
export function SosRankChip({
  entry,
  opponent,
  position,
}: {
  entry: StrengthOfScheduleEntryLike | undefined;
  opponent: string | null;
  position: string;
}) {
  const rank = positionalSosRank(entry, opponent, position);
  if (rank === null) return null;
  const posLabel = position === "DEF" ? "DST" : position;
  const tone = sosToneFromRank(rank);
  return (
    <span
      className={`matchup-reference-tag sos-rank-chip${tone}`}
      aria-label={`${posLabel} strength of schedule rank ${rank}${tone === " sos-soft" ? ", soft matchup" : tone === " sos-tough" ? ", tough matchup" : ""}`}
    >
      {posLabel} · #{rank}
    </span>
  );
}

export function MatchupTag({
  team,
  opponent,
  isAway,
  isBye = false,
  position,
  entry,
  className = "",
  onClick,
}: {
  team: string | null;
  opponent: string | null;
  isAway: boolean | null | undefined;
  isBye?: boolean;
  position: string;
  entry: StrengthOfScheduleEntryLike | undefined;
  className?: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const base = opponent ? `${team ?? "FA"} ${isAway ? "@" : "vs"} ${opponent}` : isBye ? "BYE" : "—";
  const tone = matchupTone(entry, opponent, position);
  // The label is just the matchup; the triangle and color carry ease visually, the aria-label in words.
  const quality = tone === " sos-soft" ? "easy matchup" : tone === " sos-tough" ? "tough matchup" : null;
  const ariaLabel = quality ? `${base}, ${quality}` : base;
  const tagClassName = `matchup-reference-tag${tone}${className ? ` ${className}` : ""}`;
  if (!onClick || !team || !opponent) return <span className={tagClassName}>{base}{quality ? <span className="sr-only">, {quality}</span> : null}</span>;
  return (
    <button type="button" className={`${tagClassName} matchup-reference-button`} onClick={(event) => onClick?.(event)} aria-label={ariaLabel} aria-description="View matchup data" aria-haspopup="dialog">
      <span className="matchup-reference-button-label">{base}</span>
    </button>
  );
}

type DepthRank = { position: string; rank: number };

/** How a player moved on the depth chart over the past week; null when he held his rank or was unlisted. */
export function depthChange(current: DepthRank | undefined, previous: DepthRank | undefined): { direction: "up" | "down"; position: string; from: number } | null {
  if (!current || !previous || current.position !== previous.position || current.rank === previous.rank) return null;
  return { direction: current.rank < previous.rank ? "up" : "down", position: current.position, from: previous.rank };
}

/** "▲ from 2": the move, in the app's up and down tones. `compact` keeps only the arrow. */
export function DepthChangeMark({ change, compact = false }: { change: NonNullable<ReturnType<typeof depthChange>>; compact?: boolean }) {
  const label = `${change.direction === "up" ? "Up" : "Down"} from ${change.position}${change.from} on the depth chart`;
  return (
    <span className={`depth-change is-${change.direction}`} role="img" aria-label={label}>
      <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "center", gap: 3 }}><MoveTriangle direction={change.direction} />{compact ? "" : `from ${change.from}`}</span>
    </span>
  );
}

/** The floor/ceiling word and handcuff note that sit beside a player's tier chip. */
export function ProfileChips({ profile, handcuffTo }: { profile: string | null; handcuffTo: string | null }) {
  return (
    <>
      {profile ? <span className="depth-chart-tag" title="From this player's weekly scores this season">{profile}</span> : null}
      {handcuffTo ? <span className="depth-chart-tag" title="Backup running back on the depth chart">Handcuff · {handcuffTo}</span> : null}
    </>
  );
}
